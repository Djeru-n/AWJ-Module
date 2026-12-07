import { ApiError, type AquilonClient, type LogFn } from './api.js'
import { systemResource, type Resource } from './resources.js'

export interface PollerHooks {
	/** A polled value changed. `owners` are the ids of the feedbacks that watch this resource. */
	onChange(key: string, value: unknown, owners: string[]): void
	/** The device did not answer for several polls in a row. */
	onLost(): void
	/** Round-trip time of the heartbeat request (GET /system) in milliseconds, reported after each poll. */
	onLatency?(ms: number): void
	log: LogFn
}

const HEARTBEAT_OWNER = '__heartbeat'
/** Owners starting with this prefix are internal (variables), not feedbacks. They are never reported as owners. */
export const INTERNAL_PREFIX = '__'
const LOST_AFTER_FAILED_TICKS = 3

/**
 * The REST API has no push notifications, so live state (layer sources, input signal, audio mute, ...)
 * is polled. Only resources that are watched by a feedback are polled, plus /system as heartbeat.
 */
export class Poller {
	readonly #watchers = new Map<string, Resource>() // owner -> resource
	readonly #values = new Map<string, unknown>()
	readonly #pending = new Set<string>()
	#timer: NodeJS.Timeout | undefined
	#nudgeTimer: NodeJS.Timeout | undefined
	#running = false
	#failedTicks = 0
	#ticking = false

	constructor(
		private client: AquilonClient,
		private readonly hooks: PollerHooks,
		private intervalMs: number,
	) {
		this.#watchers.set(HEARTBEAT_OWNER, systemResource)
	}

	setClient(client: AquilonClient): void {
		this.client = client
	}

	setInterval(ms: number): void {
		this.intervalMs = ms
	}

	/** Subscribe `owner` (a feedback id) to a resource. Replaces the owner's previous resource. */
	watch(owner: string, resource: Resource): void {
		const previous = this.#watchers.get(owner)
		this.#watchers.set(owner, resource)
		if (previous && previous.key !== resource.key) this.#dropUnused(previous.key)
		if (this.#running && !this.#values.has(resource.key) && !this.#pending.has(resource.key)) {
			void this.#refresh([resource])
		}
	}

	unwatch(owner: string): void {
		const previous = this.#watchers.get(owner)
		this.#watchers.delete(owner)
		if (previous) this.#dropUnused(previous.key)
	}

	/** Removes all watchers whose owner id starts with `prefix` (used to re-register the variable watchers). */
	unwatchPrefix(prefix: string): void {
		for (const owner of [...this.#watchers.keys()]) if (owner.startsWith(prefix)) this.unwatch(owner)
	}

	get<T>(key: string): T | undefined {
		return this.#values.get(key) as T | undefined
	}

	get watchedCount(): number {
		return this.#watchers.size - 1
	}

	start(): void {
		if (this.#running) return
		this.#running = true
		this.#failedTicks = 0
		void this.#tick()
	}

	stop(): void {
		this.#running = false
		clearTimeout(this.#timer)
		clearTimeout(this.#nudgeTimer)
		this.#timer = undefined
		this.#nudgeTimer = undefined
	}

	/** Forget all cached values (e.g. after a reconnect) but keep the watchers. */
	clearValues(): void {
		this.#values.clear()
	}

	/** Poll soon (used after an action changed something on the device). */
	nudge(delayMs = 150): void {
		if (!this.#running || this.#nudgeTimer) return
		this.#nudgeTimer = setTimeout(() => {
			this.#nudgeTimer = undefined
			void this.#refresh(this.#uniqueResources())
		}, delayMs)
	}

	#dropUnused(key: string): void {
		for (const r of this.#watchers.values()) if (r.key === key) return
		this.#values.delete(key)
	}

	#uniqueResources(): Resource[] {
		return [...new Map([...this.#watchers.values()].map((r) => [r.key, r])).values()]
	}

	#ownersOf(key: string): string[] {
		return [...this.#watchers].filter(([o, r]) => r.key === key && !o.startsWith(INTERNAL_PREFIX)).map(([o]) => o)
	}

	async #tick(): Promise<void> {
		if (!this.#running || this.#ticking) return
		this.#ticking = true
		try {
			const { ok, transportErrors } = await this.#refresh(this.#uniqueResources())
			if (ok === 0 && transportErrors > 0) {
				if (++this.#failedTicks >= LOST_AFTER_FAILED_TICKS && this.#running) {
					this.stop()
					this.hooks.onLost()
					return
				}
			} else {
				this.#failedTicks = 0
			}
		} finally {
			this.#ticking = false
		}
		if (this.#running) this.#timer = setTimeout(() => void this.#tick(), this.intervalMs)
	}

	async #refresh(resources: Resource[]): Promise<{ ok: number; transportErrors: number }> {
		let ok = 0
		let transportErrors = 0
		await Promise.all(
			resources.map(async (res) => {
				if (this.#pending.has(res.key)) return
				this.#pending.add(res.key)
				const started = Date.now()
				try {
					const value = res.parse(await this.client.get(res.path))
					ok++
					if (res.key === systemResource.key) this.hooks.onLatency?.(Date.now() - started)
					const changed = JSON.stringify(value) !== JSON.stringify(this.#values.get(res.key))
					this.#values.set(res.key, value)
					if (changed) this.hooks.onChange(res.key, value, this.#ownersOf(res.key))
				} catch (e) {
					if (e instanceof ApiError && e.status !== 401) {
						// the device is reachable but refuses this resource (e.g. screen does not exist)
						this.hooks.log('debug', `Polling ${res.path}: ${e.message}`)
						ok++
					} else {
						transportErrors++
						this.hooks.log('debug', `Polling ${res.path} failed: ${String(e)}`)
					}
				} finally {
					this.#pending.delete(res.key)
				}
			}),
		)
		return { ok, transportErrors }
	}
}
