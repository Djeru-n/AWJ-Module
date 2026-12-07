import type { LogFn } from './api.js'
import { AwjError, type AwjClient } from './awj.js'
import type { AwjResource } from './awjresources.js'

export interface AwjStoreHooks {
	/** A watched value changed (by push or by a verification read). `owners` are the feedbacks that watch it. */
	onChange(key: string, value: unknown, owners: string[]): void
	/** The device answered none of the verification reads several times in a row */
	onStale(): void
	log: LogFn
}

/** Owners with this prefix are internal (variables) and never reported to feedbacks */
const INTERNAL_PREFIX = '__'
const CHUNK = 16
const STALE_AFTER = 3

/**
 * Keeps the values of the watched AWJ properties. They are subscribed on the TCP connection, so the device pushes changes.
 * As a safety net (the guide spells some paths in different ways) every watched property is also read again
 * every few seconds, which additionally detects a dead connection.
 */
export class AwjStore {
	#client: AwjClient | undefined
	readonly #watchers = new Map<string, Map<string, AwjResource>>() // owner -> key -> resource
	readonly #values = new Map<string, unknown>()
	#verifyTimer: NodeJS.Timeout | undefined
	#subscribeTimer: NodeJS.Timeout | undefined
	#failedRounds = 0
	#running = false

	constructor(
		private readonly hooks: AwjStoreHooks,
		private readonly verifyMs = 5000,
		private readonly getTimeoutMs = 3000,
	) {}

	get(key: string): unknown {
		return this.#values.get(key)
	}

	get watchedCount(): number {
		return this.#resources().length
	}

	/** Connection established: subscribe, read everything once and keep verifying. */
	attach(client: AwjClient): void {
		this.#client = client
		this.#running = true
		this.#failedRounds = 0
		this.#subscribeNow()
		void this.#refresh(this.#resources())
		this.#schedule()
	}

	/** Connection gone. Watchers and cached values are kept; the values are marked unknown. */
	detach(): void {
		this.#running = false
		this.#client = undefined
		clearTimeout(this.#verifyTimer)
		clearTimeout(this.#subscribeTimer)
		this.#verifyTimer = this.#subscribeTimer = undefined
		const keys = [...this.#values.keys()]
		this.#values.clear()
		for (const key of keys) this.hooks.onChange(key, undefined, this.#ownersOf(key))
	}

	/** Makes `owner` watch exactly these properties (replaces what it watched before). */
	watchSet(owner: string, resources: AwjResource[]): void {
		const before = new Set(this.#resources().map((r) => r.path))
		this.#watchers.set(owner, new Map(resources.map((r) => [r.key, r])))
		this.#afterChange(before)
	}

	unwatch(owner: string): void {
		const before = new Set(this.#resources().map((r) => r.path))
		this.#watchers.delete(owner)
		this.#afterChange(before)
	}

	unwatchPrefix(prefix: string): void {
		const before = new Set(this.#resources().map((r) => r.path))
		for (const owner of [...this.#watchers.keys()]) if (owner.startsWith(prefix)) this.#watchers.delete(owner)
		this.#afterChange(before)
	}

	/** A message from the device (answer or push). Returns true when it belongs to a watched property. */
	handleMessage(path: string, value: unknown): boolean {
		let known = false
		for (const res of this.#resources())
			if (res.path === path) {
				this.#apply(res, value)
				known = true
			}
		return known
	}

	stop(): void {
		this.detach()
		this.#watchers.clear()
	}

	// ---- internals -------------------------------------------------------------------------

	#resources(): AwjResource[] {
		return [...new Map([...this.#watchers.values()].flatMap((m) => [...m]).map(([k, r]) => [k, r])).values()]
	}

	#ownersOf(key: string): string[] {
		return [...this.#watchers]
			.filter(([owner, m]) => !owner.startsWith(INTERNAL_PREFIX) && m.has(key))
			.map(([owner]) => owner)
	}

	#afterChange(beforePaths: Set<string>): void {
		const now = this.#resources()
		const keys = new Set(now.map((r) => r.key))
		const paths = new Set(now.map((r) => r.path))
		for (const key of [...this.#values.keys()]) if (!keys.has(key)) this.#values.delete(key)
		if (!this.#client) return
		if (paths.size !== beforePaths.size || [...paths].some((p) => !beforePaths.has(p))) {
			clearTimeout(this.#subscribeTimer)
			this.#subscribeTimer = setTimeout(() => this.#subscribeNow(), 100)
		}
		const fresh = now.filter((r) => !this.#values.has(r.key))
		if (fresh.length > 0) void this.#refresh(fresh)
	}

	#subscribeNow(): void {
		clearTimeout(this.#subscribeTimer)
		this.#subscribeTimer = undefined
		this.#client?.subscribe([...new Set(this.#resources().map((r) => r.path))])
	}

	#apply(res: AwjResource, raw: unknown): void {
		const value = res.parse(raw)
		const changed = JSON.stringify(value) !== JSON.stringify(this.#values.get(res.key))
		this.#values.set(res.key, value)
		if (changed) this.hooks.onChange(res.key, value, this.#ownersOf(res.key))
	}

	async #refresh(resources: AwjResource[]): Promise<void> {
		const client = this.#client
		if (!client || resources.length === 0) return
		let ok = 0
		for (let i = 0; i < resources.length; i += CHUNK) {
			await Promise.all(
				resources.slice(i, i + CHUNK).map(async (res) => {
					try {
						const raw = await client.get(res.path, this.getTimeoutMs)
						if (this.#client === client) this.#apply(res, raw)
						ok++
					} catch (e) {
						if (e instanceof AwjError) ok++ // an error message is still an answer
						this.hooks.log('debug', `AWJ read ${res.path}: ${e instanceof Error ? e.message : String(e)}`)
					}
				}),
			)
		}
		if (this.#client !== client) return
		// a device that answers errors still answers; only silence counts
		this.#failedRounds = ok === 0 ? this.#failedRounds + 1 : 0
		if (this.#failedRounds >= STALE_AFTER) {
			this.#failedRounds = 0
			this.hooks.onStale()
		}
	}

	#schedule(): void {
		clearTimeout(this.#verifyTimer)
		if (!this.#running) return
		this.#verifyTimer = setTimeout(() => {
			void this.#refresh(this.#resources()).finally(() => this.#schedule())
		}, this.verifyMs)
	}
}
