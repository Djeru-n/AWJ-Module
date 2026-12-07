import type { AquilonClient, LogFn } from './api.js'

/** Snapshot collections of the device: /api/device/snapshots/<kind>/<n> (PNG, 256 x 256 at most) */
export type ThumbnailKind = 'inputs' | 'images' | 'outputs' | 'multiviewers' | 'timers'

export const THUMBNAIL_LIMITS: Record<ThumbnailKind, number> = {
	inputs: 256,
	images: 192,
	outputs: 96,
	multiviewers: 8,
	timers: 4,
}

export const THUMBNAIL_CHOICES: { id: ThumbnailKind; label: string }[] = [
	{ id: 'inputs', label: 'Live input' },
	{ id: 'images', label: 'Still image' },
	{ id: 'outputs', label: 'Output' },
	{ id: 'multiviewers', label: 'Multiviewer' },
	{ id: 'timers', label: 'Timer' },
]

export const thumbnailPath = (kind: ThumbnailKind, n: number): string => `/api/device/snapshots/${kind}/${n}`

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47])

interface Entry {
	kind: ThumbnailKind
	n: number
	owners: Set<string>
	png64: string | undefined
	fetchedAt: number
}

/**
 * Loads the thumbnails that feedbacks show on buttons. The device accepts at most one snapshot request per second,
 * so all downloads share one queue: always the picture that was refreshed longest ago comes next.
 */
export class ThumbnailService {
	readonly #entries = new Map<string, Entry>()
	readonly #byOwner = new Map<string, string>()
	#timer: NodeJS.Timeout | undefined
	#running = false
	#busy = false
	#lastRequest = 0

	constructor(
		private client: AquilonClient,
		private readonly hooks: { onUpdate(owners: string[]): void; log: LogFn },
		private refreshMs = 2000,
		private readonly minGapMs = 1100,
	) {}

	setClient(client: AquilonClient): void {
		this.client = client
	}

	setRefresh(seconds: number): void {
		this.refreshMs = Math.max(1, seconds) * 1000
	}

	/** Registers the feedback `owner` for a picture and returns the last one received (base64 PNG). */
	watch(owner: string, kind: ThumbnailKind, n: number): string | undefined {
		const key = `${kind}/${n}`
		const previous = this.#byOwner.get(owner)
		if (previous !== key) {
			if (previous) this.#release(owner, previous)
			this.#byOwner.set(owner, key)
		}
		let entry = this.#entries.get(key)
		if (!entry) this.#entries.set(key, (entry = { kind, n, owners: new Set(), png64: undefined, fetchedAt: 0 }))
		entry.owners.add(owner)
		this.#kick()
		return entry.png64
	}

	unwatch(owner: string): void {
		const key = this.#byOwner.get(owner)
		if (key) this.#release(owner, key)
		this.#byOwner.delete(owner)
	}

	start(): void {
		this.#running = true
		this.#kick()
	}

	stop(): void {
		this.#running = false
		clearTimeout(this.#timer)
		this.#timer = undefined
	}

	/** Forget the downloaded pictures (after a reconnect) */
	clear(): void {
		for (const e of this.#entries.values()) {
			e.png64 = undefined
			e.fetchedAt = 0
		}
	}

	#release(owner: string, key: string): void {
		const entry = this.#entries.get(key)
		entry?.owners.delete(owner)
		if (entry && entry.owners.size === 0) this.#entries.delete(key)
	}

	#kick(): void {
		if (!this.#running || this.#timer || this.#busy || this.#entries.size === 0) return
		this.#timer = setTimeout(() => {
			this.#timer = undefined
			void this.#next()
		}, 0)
	}

	async #next(): Promise<void> {
		const now = Date.now()
		const due = [...this.#entries.values()]
			.filter((e) => now - e.fetchedAt >= this.refreshMs)
			.sort((a, b) => a.fetchedAt - b.fetchedAt)[0]
		if (due) {
			this.#busy = true
			due.fetchedAt = now
			this.#lastRequest = now
			try {
				const data = await this.client.getBinary(thumbnailPath(due.kind, due.n))
				if (data.subarray(0, 4).equals(PNG_MAGIC)) {
					const png64 = data.toString('base64')
					if (png64 !== due.png64) {
						due.png64 = png64
						this.hooks.onUpdate([...due.owners])
					}
				} else {
					this.hooks.log('debug', `Thumbnail ${due.kind}/${due.n} is not a PNG picture`)
				}
			} catch (e) {
				this.hooks.log('debug', `Thumbnail ${due.kind}/${due.n}: ${e instanceof Error ? e.message : String(e)}`)
			} finally {
				this.#busy = false
			}
		}
		if (!this.#running || this.#entries.size === 0) return
		// at most one request per gap, and not before the next picture is due
		const after = Date.now()
		const nextDue = Math.min(...[...this.#entries.values()].map((e) => e.fetchedAt + this.refreshMs))
		const wait = Math.max(this.#lastRequest + this.minGapMs - after, nextDue - after, 10)
		this.#timer = setTimeout(() => {
			this.#timer = undefined
			void this.#next()
		}, wait)
	}
}
