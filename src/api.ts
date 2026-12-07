/**
 * Thin HTTP client for the Analog Way Aquilon REST API (firmware v4.0 or higher).
 *
 * Base address: http://<ip>/api/tpp/v1  (see "Aquilon REST API Programmer's Guide")
 * Authentication (only when the Web RCS is password protected):
 *   POST /auth/login?identifier=Admin&password=<pwd>  ->  Set-Cookie: auth-jwt=...
 *   The cookie has to be sent with every following request.
 */

export const API_BASE = '/api/tpp/v1'

export type LogFn = (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly method: string,
		readonly path: string,
		readonly body: string,
	) {
		super(`${method} ${path} failed with HTTP ${status}${body ? `: ${body.slice(0, 200)}` : ''}`)
		this.name = 'ApiError'
	}
}

export interface ClientOptions {
	host: string
	port: number
	/** Password of the "Admin" user. Leave empty if the Web RCS is not password protected. */
	password?: string
	timeoutMs?: number
	/** Maximum number of parallel requests towards the device */
	maxConcurrent?: number
}

/** Strips scheme, path and surrounding whitespace the user may have typed into the host field. */
export function normalizeHost(host: string): string {
	let h = host.trim().replace(/^https?:\/\//i, '')
	h = h.split('/')[0]
	// bare IPv6 address -> needs brackets inside a URL
	if (h.includes(':') && !h.startsWith('[') && h.split(':').length > 2) h = `[${h}]`
	return h
}

export class AquilonClient {
	#cookie = ''
	#active = 0
	#waiters: (() => void)[] = []
	#loginPromise: Promise<void> | undefined
	readonly #abort = new AbortController()
	readonly #timeoutMs: number
	readonly #maxConcurrent: number

	constructor(
		private readonly options: ClientOptions,
		private readonly log: LogFn = () => undefined,
	) {
		this.#timeoutMs = options.timeoutMs ?? 5000
		this.#maxConcurrent = options.maxConcurrent ?? 6
	}

	get origin(): string {
		return `http://${normalizeHost(this.options.host)}:${this.options.port}`
	}

	get isAuthenticated(): boolean {
		return this.#cookie !== ''
	}

	/** Cancels all running requests; the client must not be used afterwards. */
	destroy(): void {
		this.#abort.abort()
		this.#waiters = []
	}

	async get<T = unknown>(path: string): Promise<T> {
		return (await this.#request('GET', path)) as T
	}

	/**
	 * Downloads a file from the device. `path` is relative to the host, not to the REST base
	 * (for example the snapshots under /api/device/snapshots/).
	 */
	async getBinary(path: string): Promise<Buffer> {
		for (let attempt = 0; ; attempt++) {
			await this.#acquire()
			let status: number
			let data: Buffer
			const cookie = this.#cookie
			try {
				const res = await fetch(this.origin + path, {
					headers: cookie ? { Cookie: cookie } : {},
					signal: this.#signal(),
				})
				status = res.status
				data = Buffer.from(await res.arrayBuffer())
			} finally {
				this.#release()
			}
			if (status === 401 && attempt === 0 && this.options.password) {
				if (this.#cookie === cookie) await this.login()
				continue
			}
			if (status >= 400) throw new ApiError(status, 'GET', path, '')
			return data
		}
	}

	async post(path: string, body?: unknown): Promise<unknown> {
		return this.#request('POST', path, body)
	}

	async login(): Promise<void> {
		// concurrent callers share one login
		this.#loginPromise ??= this.#doLogin().finally(() => {
			this.#loginPromise = undefined
		})
		return this.#loginPromise
	}

	async #doLogin(): Promise<void> {
		const password = this.options.password ?? ''
		const path = `/auth/login?identifier=Admin&password=${encodeURIComponent(password)}`
		const res = await fetch(this.origin + path, {
			method: 'POST',
			signal: this.#signal(),
		})
		const text = await res.text()
		if (!res.ok) throw new ApiError(res.status, 'POST', '/auth/login', text)

		const setCookies =
			typeof res.headers.getSetCookie === 'function'
				? res.headers.getSetCookie()
				: [res.headers.get('set-cookie') ?? '']
		const auth = setCookies.map((c) => c.split(';')[0].trim()).find((c) => c.startsWith('auth-jwt='))
		if (!auth) throw new Error('Login was accepted but the device did not send an auth cookie')
		this.#cookie = auth
		this.log('debug', 'Logged in to the device')
	}

	#signal(): AbortSignal {
		return AbortSignal.any([this.#abort.signal, AbortSignal.timeout(this.#timeoutMs)])
	}

	async #acquire(): Promise<void> {
		if (this.#active < this.#maxConcurrent) {
			this.#active++
			return
		}
		await new Promise<void>((resolve) => this.#waiters.push(resolve))
	}

	#release(): void {
		const next = this.#waiters.shift()
		if (next) next()
		else this.#active--
	}

	async #fetchOnce(
		method: string,
		path: string,
		body: unknown,
	): Promise<{ status: number; text: string; cookie: string }> {
		await this.#acquire()
		try {
			const cookie = this.#cookie
			const headers: Record<string, string> = {}
			if (method === 'POST') headers['Content-Type'] = 'application/json'
			if (cookie) headers['Cookie'] = cookie
			const res = await fetch(this.origin + API_BASE + path, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: this.#signal(),
			})
			return { status: res.status, text: await res.text(), cookie }
		} finally {
			this.#release()
		}
	}

	async #request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
		for (let attempt = 0; ; attempt++) {
			const { status, text, cookie } = await this.#fetchOnce(method, path, body)

			if (status === 401 && attempt === 0 && this.options.password) {
				// token missing or expired -> log in again and retry once.
				// If another request already renewed the cookie in the meantime, just retry.
				if (this.#cookie === cookie) await this.login()
				continue
			}
			if (status >= 400) throw new ApiError(status, method, path, text)
			if (!text) return undefined
			try {
				return JSON.parse(text)
			} catch {
				return text
			}
		}
	}
}
