// A small fake Aquilon that implements the endpoints of the REST API Programmer's Guide v6.0.
import http from 'node:http'

export async function startMock({ password } = {}) {
	const calls = [] // every POST: { path, body }
	const hits = { get: 0 }
	const snapshots = [] // { path, at }
	const validCookies = new Set()
	let issued = 0

	const model = {
		screens: { 1: 'Main', 2: 'Side', 3: 'Back', 4: 'Spare' },
		disabledScreens: new Set([4]),
		aux: { 1: 'Stream', 2: 'Rec' },
		inputs: { 1: 'Cam 1', 2: 'Cam 2', 3: 'PC', 4: 'Laptop', 5: 'Media', 6: 'Slides', 7: 'Aux', 8: 'Spare' },
		invalidInputs: new Set([8]),
		frozenInputs: new Set([2]),
		images: { 1: 'Logo', 2: 'Bumper', 3: 'Lower third' },
		multiviewers: { 1: 'MVW1', 2: 'MVW2' },
		layers: {}, // `${screen}:${layer}:${target}` -> { status, sourceType, sourceId }
		background: {},
		auxLayers: {},
		audio: {
			'input:1': [1, 2].map((id) => ({ id, isEnabled: true, isLevelDetected: id === 1, isMuted: false })),
			'rx-dante': [1, 2, 3].map((id) => ({
				id,
				isEnabled: true,
				isLevelDetected: false,
				isMuted: false,
				label: `Ch ${id}`,
			})),
			'output:1': [1, 2].map((id) => ({
				id,
				isEnabled: true,
				isLevelDetected: false,
				isMuted: false,
				sourceType: 'none',
			})),
			'output:2': [1, 2].map((id) => ({
				id,
				isEnabled: true,
				isLevelDetected: false,
				isMuted: true,
				sourceType: 'none',
			})),
			'tx-dante': [1, 2].map((id) => ({
				id,
				isEnabled: true,
				isLevelDetected: false,
				isMuted: false,
				label: `T${id}`,
				sourceType: 'none',
			})),
			'multiviewer:2': [1, 2, 3, 4, 5].map((id) => ({
				id,
				isEnabled: true,
				isLevelDetected: false,
				isMuted: false,
				sourceType: 'none',
			})),
			'multiviewer:1': [1].map((id) => ({
				id,
				isEnabled: true,
				isLevelDetected: false,
				isMuted: false,
				sourceType: 'none',
			})),
		},
		widgets: {
			'1:1': { isEnabled: true, source: { sourceType: 'input', sourceId: 3 } },
			'1:2': { isEnabled: true, source: { sourceType: 'auxiliary-screen-program', sourceId: 1 } },
		},
		backgroundSets: { '1:1': { isEmpty: false, isValid: true }, '1:2': { isEmpty: true, isValid: false } },
		failAll: false,
		png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	}
	model.layers['1:1:program'] = { status: 'open', sourceType: 'input', sourceId: 3 }
	model.layers['1:1:preview'] = { status: 'open', sourceType: 'image', sourceId: 1 }
	model.background['1:program'] = { target: 'program', status: 'open', sourceType: 'background-set', sourceId: 2 }

	const json = (res, status, body) => {
		res.writeHead(status, { 'Content-Type': 'application/json' })
		res.end(body === undefined ? '' : JSON.stringify(body))
	}

	const server = http.createServer((req, res) => {
		let raw = ''
		req.on('data', (c) => (raw += c))
		req.on('end', () => {
			if (model.failAll) return req.socket.destroy()
			const url = new URL(req.url, 'http://x')
			const path = url.pathname

			if (path === '/auth/login' && req.method === 'POST') {
				if (url.searchParams.get('identifier') === 'Admin' && url.searchParams.get('password') === password) {
					const token = `tok${++issued}`
					validCookies.add(token)
					res.writeHead(200, { 'Set-Cookie': `auth-jwt=${token}; Path=/; HttpOnly`, 'Content-Type': 'text/html' })
					return res.end('<html></html>')
				}
				return json(res, 401, { message: 'bad credentials' })
			}
			if (password !== undefined) {
				const cookie = /auth-jwt=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
				if (!cookie || !validCookies.has(cookie)) return json(res, 401, { message: 'unauthorized' })
			}
			if (path.startsWith('/api/device/snapshots/')) {
				snapshots.push({ path, at: Date.now() })
				const [, kind, n] = /snapshots\/(\w+)\/(\d+)$/.exec(path) ?? []
				if (!kind || +n > 8) return json(res, 404, {})
				res.writeHead(200, { 'Content-Type': 'image/png' })
				return res.end(Buffer.from(model.png, 'base64'))
			}
			if (!path.startsWith('/api/tpp/v1/')) return json(res, 404, { message: 'not found' })
			const p = path.slice('/api/tpp/v1'.length)
			let body
			try {
				body = raw ? JSON.parse(raw) : undefined
			} catch {
				return json(res, 400, { message: 'bad json' })
			}

			if (req.method === 'POST') {
				calls.push({ path: p, body, contentType: req.headers['content-type'] })
			} else hits.get++
			let m

			if (req.method === 'GET') {
				if (p === '/system')
					return json(res, 200, {
						type: 'AQL RS4',
						label: 'AQUILON',
						isLinked: false,
						version: { major: 4, minor: 2, patch: 17, beta: false },
					})
				if ((m = /^\/screens\/(\d+)$/.exec(p))) {
					const id = +m[1]
					return model.screens[id]
						? json(res, 200, { isEnabled: !model.disabledScreens.has(id), label: model.screens[id] })
						: json(res, 404, { message: 'no such screen' })
				}
				if ((m = /^\/auxiliary-screens\/(\d+)$/.exec(p)))
					// the guide spells this key "IsEnabled" for auxiliary screens
					return model.aux[+m[1]] ? json(res, 200, { IsEnabled: true, label: model.aux[+m[1]] }) : json(res, 404, {})
				if ((m = /^\/inputs\/(\d+)$/.exec(p))) {
					const id = +m[1]
					return model.inputs[id]
						? json(res, 200, {
								isEnabled: true,
								capacity: 2,
								label: model.inputs[id],
								isValid: !model.invalidInputs.has(id),
								isFrozen: model.frozenInputs.has(id),
								isVisibleInSourceLists: id !== 7,
							})
						: json(res, 404, {})
				}
				if ((m = /^\/images\/(\d+)$/.exec(p)))
					return model.images[+m[1]]
						? json(res, 200, {
								IsEnabled: true,
								capacity: 2,
								label: model.images[+m[1]],
								isValid: true,
								isVisibleInSourceLists: true,
							})
						: json(res, 404, {})
				if ((m = /^\/multiviewers\/(\d+)$/.exec(p)))
					return model.multiviewers[+m[1]]
						? json(res, 200, { isEnabled: true, isDuplication: false, label: model.multiviewers[+m[1]] })
						: json(res, 404, {})
				if ((m = /^\/screens\/(\d+)\/layers\/(\d+)\/presets\/(program|preview)$/.exec(p)))
					return json(res, 200, model.layers[`${m[1]}:${m[2]}:${m[3]}`] ?? { status: 'off', sourceType: 'none' })
				if ((m = /^\/screens\/(\d+)\/background-layer\/presets\/(program|preview)$/.exec(p)))
					return json(
						res,
						200,
						model.background[`${m[1]}:${m[2]}`] ?? { target: m[2], status: 'off', sourceType: 'none' },
					)
				if ((m = /^\/auxiliary-screens\/(\d+)\/layers\/(\d+)\/presets\/(program|preview)\/source$/.exec(p)))
					return json(res, 200, model.auxLayers[`${m[1]}:${m[2]}:${m[3]}`] ?? { sourceType: 'none' })
				if ((m = /^\/multiviewers\/(\d+)\/widgets\/(\d+)$/.exec(p)))
					return model.widgets[`${m[1]}:${m[2]}`]
						? json(res, 200, { isEnabled: model.widgets[`${m[1]}:${m[2]}`].isEnabled })
						: json(res, 404, {})
				if ((m = /^\/multiviewers\/(\d+)\/widgets\/(\d+)\/source$/.exec(p)))
					return model.widgets[`${m[1]}:${m[2]}`]
						? json(res, 200, model.widgets[`${m[1]}:${m[2]}`].source)
						: json(res, 404, {})
				if ((m = /^\/screens\/(\d+)\/background-sets\/(\d+)$/.exec(p)))
					return model.backgroundSets[`${m[1]}:${m[2]}`]
						? json(res, 200, model.backgroundSets[`${m[1]}:${m[2]}`])
						: json(res, 404, {})
				const audio = audioRoute(p)
				if (audio && !audio.rest)
					return model.audio[audio.key] ? json(res, 200, model.audio[audio.key]) : json(res, 404, {})
				return json(res, 404, { message: 'unknown GET ' + p })
			}

			// POST: mutate where tests need to observe the effect
			const audio = audioRoute(p)
			if (audio && audio.rest && model.audio[audio.key]) {
				const list = model.audio[audio.key]
				const [a, b] = audio.rest.split('/').filter(Boolean)
				if (a === 'mute' || a === 'unmute') list.forEach((c) => (c.isMuted = a === 'mute'))
				else if (b === 'mute' || b === 'unmute')
					list.filter((c) => c.id === +a).forEach((c) => (c.isMuted = b === 'mute'))
				else if (b === 'source') list.filter((c) => c.id === +a).forEach((c) => Object.assign(c, body))
				return json(res, 204)
			}
			if ((m = /^\/screens\/(\d+)\/layers\/(\d+)\/presets\/(program|preview)\/source$/.exec(p))) {
				model.layers[`${m[1]}:${m[2]}:${m[3]}`] = { status: 'open', ...body }
				return json(res, 204)
			}
			if ((m = /^\/auxiliary-screens\/(\d+)\/layers\/(\d+)\/presets\/(program|preview)\/source$/.exec(p))) {
				model.auxLayers[`${m[1]}:${m[2]}:${m[3]}`] = body
				return json(res, 204)
			}
			if (
				/^\/(take|load-master-memory|system\/(reboot|shutdown))$/.test(p) ||
				/^\/(screens|auxiliary-screens|multiviewers)\/\d+\/(take|load-memory)$/.test(p) ||
				/^\/screens\/\d+\/background-layer\/presets\/(program|preview)\/source$/.test(p) ||
				/^\/multiviewers\/\d+\/widgets\/\d+\/source$/.test(p)
			)
				return json(res, 204)
			return json(res, 404, { message: 'unknown POST ' + p })
		})
	})

	function audioRoute(p) {
		let m
		if ((m = /^\/audio\/receivers\/inputs\/(\d+)\/channels(.*)$/.exec(p))) return { key: `input:${m[1]}`, rest: m[2] }
		if ((m = /^\/audio\/receivers\/dante\/channels(.*)$/.exec(p))) return { key: 'rx-dante', rest: m[1] }
		if ((m = /^\/audio\/transmitters\/outputs\/(\d+)\/channels(.*)$/.exec(p)))
			return { key: `output:${m[1]}`, rest: m[2] }
		if ((m = /^\/audio\/transmitters\/dante\/channels(.*)$/.exec(p))) return { key: 'tx-dante', rest: m[1] }
		if ((m = /^\/audio\/transmitters\/multiviewers\/(\d+)\/channels(.*)$/.exec(p)))
			return { key: `multiviewer:${m[1]}`, rest: m[2] }
		return undefined
	}

	await new Promise((r) => server.listen(0, '127.0.0.1', r))
	return {
		port: server.address().port,
		/** forget all issued tokens, as if the JWT had expired */
		expireTokens: () => validCookies.clear(),
		get logins() {
			return issued
		},
		calls,
		hits,
		snapshots,
		model,
		close: () =>
			new Promise((r) => {
				server.closeAllConnections?.()
				server.close(r)
			}),
	}
}
