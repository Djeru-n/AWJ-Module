// A small fake of the AWJ TCP protocol (Programmer's Guide v6.2): JSON messages ended by 0x04.
import net from 'node:net'

const EOT = Buffer.from([0x04])

export async function startAwjMock() {
	const sockets = new Set()
	const model = new Map([
		['DeviceObject/$screenAuxGroup/@items/S1/status/@props/transition', 'AT_DOWN'],
		['DeviceObject/presetBank/status/presetId/$screen/@items/S1/$preset/@items/A/@props/id', 3],
		['DeviceObject/presetBank/status/presetId/$screen/@items/S1/$preset/@items/B/@props/id', 5],
		['DeviceObject/$screenAuxGroup/@items/S2/status/@props/transition', 'AT_UP'],
		['DeviceObject/presetBank/status/presetId/$screen/@items/S2/$preset/@items/A/@props/id', 7],
		['DeviceObject/presetBank/status/presetId/$screen/@items/S2/$preset/@items/B/@props/id', 9],
		['DeviceObject/$screenAuxGroup/@items/A1/status/@props/transition', 'AT_DOWN'],
		['DeviceObject/presetBank/status/presetId/$auxiliary/@items/A1/$preset/@items/A/@props/id', 2],
		['DeviceObject/presetBank/status/presetId/$auxiliary/@items/A1/$preset/@items/B/@props/id', 0],
		['DeviceObject/masterPresetBank/status/lastUsed/$presetMode/@items/PROGRAM/@props/memoryId', 4],
		['DeviceObject/masterPresetBank/status/lastUsed/$presetMode/@items/PREVIEW/@props/memoryId', 6],
		['DeviceObject/$screen/@items/S1/$layer/@items/1/control/@props/freeze', ['DOWN']],
		['DeviceObject/$screen/@items/S1/$layer/@items/2/control/@props/freeze', []],
		['DeviceObject/$screen/@items/S2/$layer/@items/1/control/@props/freeze', ['DOWN', 'UP']],
		['DeviceObject/$screenAuxGroup/@items/S2/status/@props/transition', 'AT_UP'],
		['DeviceObject/$screen/@items/S1/$preset/@items/A/$layer/@items/1/keying/@props/enable', false],
		['DeviceObject/$timer/@items/TIMER_1/status/@props/state', 'IDLE'],
		['DeviceObject/$timer/@items/TIMER_1/control/@props/label', 'Opening'],
		['DeviceObject/$timer/@items/TIMER_2/status/@props/value', 65000],
		['DeviceObject/$timer/@items/TIMER_1/control/@props/type', 'COUNTDOWN'],
		['DeviceObject/$timer/@items/TIMER_2/control/@props/type', 'STOPWATCH'],
		['DeviceObject/$timer/@items/TIMER_3/control/@props/type', 'CURRENTTIME'],
		['DeviceObject/$timer/@items/TIMER_3/status/@props/value', 47109000],
		['DeviceObject/$timer/@items/TIMER_2/control/@props/label', ''],
		['DeviceObject/$timer/@items/TIMER_3/control/@props/label', 'Speaker 3'],
		['DeviceObject/$timer/@items/TIMER_2/status/@props/state', 'RUNNING'],
		['DeviceObject/$timer/@items/TIMER_3/status/@props/state', 'ELAPSED'],
		['DeviceObject/$timer/@items/TIMER_4/status/@props/state', 'PAUSED'],
	])
	const state = { silent: false, chunked: false, gets: 0 }
	const writes = [] // { path, value }
	const subs = new Map() // socket -> string[]

	const frame = (obj) => Buffer.concat([Buffer.from(JSON.stringify(obj)), EOT])
	const send = (socket, obj) => {
		if (!state.chunked) return void socket.write(frame(obj))
		// every answer is split in the middle, as TCP is free to do (answers stay in order)
		const data = frame(obj)
		socket.tail = (socket.tail ?? Promise.resolve()).then(async () => {
			socket.write(data.subarray(0, 5))
			await new Promise((r) => setTimeout(r, 5))
			socket.write(data.subarray(5))
		})
	}
	const push = (path, value) => {
		for (const [socket, list] of subs) if (list.some((p) => path.startsWith(p))) socket.write(frame({ path, value }))
	}

	const server = net.createServer((socket) => {
		sockets.add(socket)
		let buf = Buffer.alloc(0)
		socket.on('close', () => (sockets.delete(socket), subs.delete(socket)))
		socket.on('error', () => undefined)
		socket.on('data', (chunk) => {
			buf = Buffer.concat([buf, chunk])
			let i
			while ((i = buf.indexOf(0x04)) >= 0) {
				const text = buf.subarray(0, i).toString()
				buf = buf.subarray(i + 1)
				let m
				try {
					m = JSON.parse(text)
				} catch {
					socket.write(frame({ error: { code: 'E09', message: 'Unexpected command JSON token' } }))
					continue
				}
				if (m.op === 'get') {
					state.gets++
					if (state.silent) continue
					if (m.path === 'Subscriptions') send(socket, { path: m.path, value: subs.get(socket) ?? [] })
					else if (model.has(m.path)) send(socket, { path: m.path, value: model.get(m.path) })
					else send(socket, { error: { code: 'E12', message: `Unexpected path \\"${m.path}\\"` } })
				} else if (m.op === 'replace') {
					if (m.path === 'Subscriptions') {
						subs.set(socket, m.value)
						if (!state.silent) socket.write(frame({ path: m.path, value: m.value }))
					} else {
						writes.push({ path: m.path, value: m.value })
						model.set(m.path, m.value)
						push(m.path, m.value)
					}
				} else socket.write(frame({ error: { code: 'E11', message: 'Unexpected operator' } }))
			}
		})
	})
	await new Promise((r) => server.listen(0, '127.0.0.1', r))

	return {
		port: server.address().port,
		model,
		writes,
		state,
		/** the device changes a value (e.g. somebody uses the front panel): subscribers get a push */
		change(path, value) {
			model.set(path, value)
			push(path, value)
		},
		/** what the connections subscribed to */
		get subscriptions() {
			return [...subs.values()].flat()
		},
		get clients() {
			return sockets.size
		},
		dropClients() {
			for (const s of sockets) s.destroy()
		},
		close: () =>
			new Promise((r) => {
				for (const s of sockets) s.destroy()
				server.close(r)
			}),
	}
}
