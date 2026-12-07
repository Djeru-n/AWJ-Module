import * as net from 'node:net'
import type { LogFn } from './api.js'

/**
 * Client for the AWJ protocol (Programmer's Guide v6.2): JSON messages over TCP (default port 10606),
 * every message ends with the ASCII character 0x04.
 *
 *   read   {"op":"get","path":"DeviceObject/..."}                 -> {"path":"...","value":...}
 *   write  {"op":"replace","path":"DeviceObject/...","value":...}  -> (no answer)
 *   push   {"op":"replace","path":"Subscriptions","value":[paths]} -> changes of paths that start with
 *          one of the subscribed paths are sent as {"path":...,"value":...} without being asked
 *   error  {"error":{"code":"E12","message":"..."}}
 */

/** The device answered, but with an error message (for example an unknown path) */
export class AwjError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(`${code}: ${message}`)
		this.name = 'AwjError'
	}
}

export const AWJ_PORT = 10606
const EOT = 0x04

export interface AwjHooks {
	/** Any {path, value} message: answer to a get, or a pushed change */
	onMessage(path: string, value: unknown): void
	/** The connection was lost or could not be established */
	onClose(reason: string): void
	log: LogFn
}

interface Pending {
	resolve: (value: unknown) => void
	reject: (error: Error) => void
	timer: NodeJS.Timeout
}

export class AwjClient {
	#socket: net.Socket | undefined
	#buffer = Buffer.alloc(0)
	#connected = false
	#closedByUs = false
	readonly #pending = new Map<string, Set<Pending>>()

	constructor(
		private readonly options: { host: string; port: number; connectTimeoutMs?: number },
		private readonly hooks: AwjHooks,
	) {}

	get connected(): boolean {
		return this.#connected
	}

	async connect(): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const socket = net.createConnection({ host: this.options.host, port: this.options.port })
			this.#socket = socket
			socket.setNoDelay(true)
			socket.setKeepAlive(true, 5000)
			socket.setTimeout(this.options.connectTimeoutMs ?? 4000)
			let opened = false

			socket.once('connect', () => {
				opened = true
				this.#connected = true
				socket.setTimeout(0)
				resolve()
			})
			socket.on('data', (chunk: Buffer | string) =>
				this.#onData(typeof chunk === 'string' ? Buffer.from(chunk) : chunk),
			)
			socket.on('timeout', () => socket.destroy(new Error('Connection timed out')))
			socket.on('error', (e) => {
				if (!opened) reject(e)
				this.hooks.log('debug', `AWJ socket error: ${e.message}`)
			})
			socket.on('close', () => {
				const wasConnected = this.#connected
				this.#connected = false
				this.#failAll(new Error('AWJ connection closed'))
				if (!opened) reject(new Error('AWJ connection closed'))
				else if (wasConnected && !this.#closedByUs) this.hooks.onClose('connection closed by the device')
			})
		})
	}

	/** Closes the connection; no onClose hook is called. */
	close(): void {
		this.#closedByUs = true
		this.#connected = false
		this.#socket?.destroy()
		this.#failAll(new Error('AWJ connection closed'))
	}

	/** Reads one property. Rejects after `timeoutMs` or when the device reports an error for this path. */
	async get(path: string, timeoutMs = 3000): Promise<unknown> {
		return new Promise<unknown>((resolve, reject) => {
			if (!this.#connected) return reject(new Error('The AWJ connection is not established'))
			const entry: Pending = {
				resolve,
				reject,
				timer: setTimeout(() => {
					this.#remove(path, entry)
					reject(new Error(`No answer for ${path}`))
				}, timeoutMs),
			}
			let set = this.#pending.get(path)
			if (!set) this.#pending.set(path, (set = new Set()))
			set.add(entry)
			this.#send({ op: 'get', path })
		})
	}

	/** Writes one property. The device does not answer a successful write. */
	set(path: string, value: unknown): void {
		if (!this.#connected) throw new Error('The AWJ connection (TCP port) is not established')
		this.#send({ op: 'replace', path, value })
	}

	/** Replaces the list of subscribed path prefixes of this connection. */
	subscribe(paths: string[]): void {
		if (!this.#connected) return
		this.#send({ op: 'replace', path: 'Subscriptions', value: paths })
	}

	#send(message: Record<string, unknown>): void {
		this.#socket?.write(Buffer.concat([Buffer.from(JSON.stringify(message), 'utf8'), Buffer.from([EOT])]))
	}

	#remove(path: string, entry: Pending): void {
		const set = this.#pending.get(path)
		set?.delete(entry)
		if (set?.size === 0) this.#pending.delete(path)
	}

	#failAll(error: Error): void {
		for (const set of this.#pending.values())
			for (const entry of set) {
				clearTimeout(entry.timer)
				entry.reject(error)
			}
		this.#pending.clear()
	}

	#onData(chunk: Buffer): void {
		this.#buffer = Buffer.concat([this.#buffer, chunk])
		let end: number
		while ((end = this.#buffer.indexOf(EOT)) >= 0) {
			const frame = this.#buffer.subarray(0, end).toString('utf8').trim()
			this.#buffer = this.#buffer.subarray(end + 1)
			if (frame) this.#onFrame(frame)
		}
	}

	#onFrame(frame: string): void {
		let message: unknown
		try {
			message = JSON.parse(frame)
		} catch {
			this.hooks.log('debug', `AWJ: ignoring a message that is not JSON: ${frame.slice(0, 120)}`)
			return
		}
		if (message === null || typeof message !== 'object') return
		const m = message as { path?: unknown; value?: unknown; error?: { code?: unknown; message?: unknown } }

		if (m.error) {
			const text = typeof m.error.message === 'string' ? m.error.message : JSON.stringify(m.error)
			const code = typeof m.error.code === 'string' ? m.error.code : '?'
			// the error text quotes the offending path, which tells us which read failed
			let matched = false
			for (const [path, set] of this.#pending) {
				if (!text.includes(path)) continue
				matched = true
				for (const entry of set) {
					clearTimeout(entry.timer)
					entry.reject(new AwjError(code, text))
				}
				this.#pending.delete(path)
			}
			if (!matched) this.hooks.log('warn', `AWJ error ${code}: ${text}`)
			return
		}
		if (typeof m.path !== 'string') return

		const set = this.#pending.get(m.path)
		if (set) {
			this.#pending.delete(m.path)
			for (const entry of set) {
				clearTimeout(entry.timer)
				entry.resolve(m.value)
			}
		}
		this.hooks.onMessage(m.path, m.value)
	}
}
