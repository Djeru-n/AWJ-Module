/* Tests run against the compiled output in dist/ */
/* eslint-disable n/no-unpublished-import */
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startMock } from './mock-aquilon.mjs'
import { ApiError, AquilonClient, normalizeHost } from '../dist/api.js'
import { DeviceState, discoverDevice, scanRange } from '../dist/state.js'
import { Poller } from '../dist/poller.js'
import { UpdateActions, int, magicPacket } from '../dist/actions.js'
import { UpdateFeedbacks } from '../dist/feedbacks.js'
import { UpdatePresets } from '../dist/presets.js'
import { UpdateVariableDefinitions, variableEntries } from '../dist/variables.js'
import { resolveSource } from '../dist/sources.js'
import { startAwjMock } from './mock-awj.mjs'
import { AwjClient } from '../dist/awj.js'
import { AwjStore } from '../dist/awjstore.js'
import {
	frozenOn,
	loadedMemory,
	memoryResources,
	masterMemoryResource,
	slotFor,
	formatTimerMs,
	timerLabelResource,
	timerTypeResource,
	timerValueResource,
	timerStateResource,
} from '../dist/awjresources.js'
import { ThumbnailService } from '../dist/thumbnails.js'
import { timerChoices } from '../dist/choices.js'
import { inputResource, layerResource, parseInput, parseScreen } from '../dist/resources.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const noLog = () => undefined

/** Minimal stand-in for ModuleInstance: everything the action / feedback / preset builders touch. */
async function makeSelf(mock, { pollMs = 40, password } = {}) {
	const client = new AquilonClient({ host: '127.0.0.1', port: mock.port, password }, noLog)
	if (password) await client.login()
	const changes = []
	const poller = new Poller(
		client,
		{
			log: noLog,
			onChange: (key, value, owners) => changes.push({ key, value, owners }),
			onLost: () => changes.push('LOST'),
		},
		pollMs,
	)
	const self = {
		client,
		poller,
		changes,
		deviceState: new DeviceState(),
		config: { macAddress: '', host: '127.0.0.1', port: mock.port },
		logs: [],
		log: (level, message) => self.logs.push({ level, message }),
		actions: undefined,
		feedbacks: undefined,
		presets: undefined,
		presetSections: undefined,
		variableDefs: undefined,
		variableValues: {},
		setActionDefinitions: (d) => (self.actions = d),
		setFeedbackDefinitions: (d) => (self.feedbacks = d),
		setPresetDefinitions: (sections, p) => ((self.presetSections = sections), (self.presets = p)),
		setVariableDefinitions: (d) => (self.variableDefs = d),
		setVariableValues: (v) => Object.assign(self.variableValues, v),
		rescan: async () => undefined,
	}
	await discoverDevice(client, self.deviceState, noLog)
	self.deviceState.connected = true
	return self
}

describe('helpers', () => {
	test('normalizeHost strips scheme and path', () => {
		assert.equal(normalizeHost(' http://10.0.0.5/web '), '10.0.0.5')
		assert.equal(normalizeHost('aquilon.local'), 'aquilon.local')
		assert.equal(normalizeHost('fe80::1'), '[fe80::1]')
	})
	test('int validates numbers and numeric strings', () => {
		assert.equal(int(5, 'x', 1, 10), 5)
		assert.equal(int('7', 'x', 1, 10), 7)
		assert.throws(() => int(0, 'x', 1, 10), /between 1 and 10/)
		assert.throws(() => int(1.5, 'x', 1, 10))
		assert.throws(() => int('abc', 'x', 1, 10))
	})
	test('magic packet is 102 bytes: 6x FF + 16x MAC', () => {
		const p = magicPacket('00:25:90:3D:11:4A')
		assert.equal(p.length, 102)
		assert.deepEqual([...p.subarray(0, 6)], Array(6).fill(255))
		assert.deepEqual([...p.subarray(96, 102)], [0x00, 0x25, 0x90, 0x3d, 0x11, 0x4a])
		assert.throws(() => magicPacket('nonsense'))
		assert.throws(() => magicPacket('00:25:90:3D:11'))
	})
	test('resolveSource', () => {
		assert.deepEqual(resolveSource({ sourceType: 'input', inputId: 3 }), { sourceType: 'input', sourceId: 3 })
		assert.deepEqual(resolveSource({ sourceType: 'none' }), { sourceType: 'none' })
		assert.deepEqual(resolveSource({ sourceType: 'screen-preview', screenSourceId: 2 }), {
			sourceType: 'screen-preview',
			sourceId: 2,
		})
		assert.throws(() => resolveSource({ sourceType: 'input' }), /needs a number/)
	})
	test("parsers accept the guide's inconsistent key casing", () => {
		assert.equal(parseScreen({ IsEnabled: true, label: 'x' }).isEnabled, true)
		assert.equal(parseInput({ isEnabled: true }).isVisibleInSourceLists, true)
	})
})

describe('client without password', () => {
	let mock
	before(async () => (mock = await startMock()))
	after(() => mock.close())

	test('GET returns parsed JSON, POST sends JSON content type', async () => {
		const c = new AquilonClient({ host: '127.0.0.1', port: mock.port })
		const sys = await c.get('/system')
		assert.equal(sys.version.major, 4)
		await c.post('/take', { screenIds: [1], auxiliaryScreenIds: [] })
		assert.deepEqual(mock.calls.at(-1), {
			path: '/take',
			body: { screenIds: [1], auxiliaryScreenIds: [] },
			contentType: 'application/json',
		})
	})
	test('HTTP errors become ApiError with status', async () => {
		const c = new AquilonClient({ host: '127.0.0.1', port: mock.port })
		await assert.rejects(
			() => c.get('/screens/99'),
			(e) => e instanceof ApiError && e.status === 404,
		)
	})
	test('scanRange stops after a batch without success', async () => {
		const seen = []
		const found = await scanRange(256, async (id) => {
			seen.push(id)
			if (id > 5) throw new ApiError(404, 'GET', '/x', '')
			return id
		})
		assert.deepEqual([...found.keys()], [1, 2, 3, 4, 5])
		assert.equal(seen.length, 32) // two batches of 16, not 256
	})
	test('scanRange rethrows transport errors', async () => {
		await assert.rejects(
			() =>
				scanRange(32, async () => {
					throw new Error('ECONNREFUSED')
				}),
			/ECONNREFUSED/,
		)
	})
	test('discovery reads the device and does not scan the whole documented range', async () => {
		const before = mock.hits.get
		const state = new DeviceState()
		await discoverDevice(new AquilonClient({ host: '127.0.0.1', port: mock.port }), state, noLog)
		const used = mock.hits.get - before
		assert.equal(state.system.type, 'AQL RS4')
		assert.equal(state.screens.size, 4)
		assert.equal(state.screens.get(4).isEnabled, false)
		assert.equal(state.auxScreens.size, 2)
		assert.equal(state.inputs.size, 8)
		assert.equal(state.images.size, 3)
		assert.equal(state.multiviewers.size, 2)
		assert.ok(used < 150, `used ${used} requests, the full documented range would be ~570`)
	})
})

describe('authentication', () => {
	let mock
	before(async () => (mock = await startMock({ password: 'secret' })))
	after(() => mock.close())

	test('requests without login are rejected with 401', async () => {
		const c = new AquilonClient({ host: '127.0.0.1', port: mock.port })
		await assert.rejects(
			() => c.get('/system'),
			(e) => e instanceof ApiError && e.status === 401,
		)
	})
	test('wrong password fails the login', async () => {
		const c = new AquilonClient({ host: '127.0.0.1', port: mock.port, password: 'nope' })
		await assert.rejects(
			() => c.login(),
			(e) => e instanceof ApiError && e.status === 401,
		)
	})
	test('login stores the cookie and sends it with following calls', async () => {
		const c = new AquilonClient({ host: '127.0.0.1', port: mock.port, password: 'secret' })
		await c.login()
		assert.ok(c.isAuthenticated)
		assert.equal((await c.get('/system')).label, 'AQUILON')
	})
	test('an expired cookie is renewed automatically and the request is retried', async () => {
		const c = new AquilonClient({ host: '127.0.0.1', port: mock.port, password: 'secret' })
		await c.login()
		const loginsBefore = mock.logins
		mock.expireTokens()
		// without the retry this would throw ApiError 401
		assert.equal((await c.get('/system')).label, 'AQUILON')
		assert.equal(mock.logins, loginsBefore + 1)
		// several parallel requests after another expiry share a single new login
		mock.expireTokens()
		const results = await Promise.all([c.get('/system'), c.get('/screens/1'), c.get('/screens/2')])
		assert.equal(results.length, 3)
		assert.equal(mock.logins, loginsBefore + 2)
	})
})

describe('actions', () => {
	let mock, self
	before(async () => {
		mock = await startMock()
		self = await makeSelf(mock)
		UpdateActions(self)
	})
	after(async () => {
		self.poller.stop()
		await mock.close()
	})
	const call = (id, options) =>
		self.actions[id].callback(
			{ options, id: 'a', controlId: 'c', actionId: id, surfaceId: undefined },
			{ signal: new AbortController().signal },
		)
	const last = () => mock.calls.at(-1)

	test('take sends the global take with screen and aux ids', async () => {
		await call('take', { screens: [1, 3], auxScreens: [2] })
		assert.deepEqual(last(), {
			path: '/take',
			body: { screenIds: [1, 3], auxiliaryScreenIds: [2] },
			contentType: 'application/json',
		})
	})
	test('take without any selection is rejected', async () => {
		await assert.rejects(() => call('take', { screens: [], auxScreens: [] }), /at least one/)
	})
	test('recall screen memory', async () => {
		await call('load_screen_memory', { screen: 2, memory: 30, target: 'program' })
		assert.deepEqual([last().path, last().body], ['/screens/2/load-memory', { memoryId: 30, target: 'program' }])
	})
	test('recall aux memory and master memory', async () => {
		await call('load_aux_memory', { aux: 3, memory: 5, target: 'preview' })
		assert.deepEqual(
			[last().path, last().body],
			['/auxiliary-screens/3/load-memory', { memoryId: 5, target: 'preview' }],
		)
		await call('load_master_memory', { memory: 10, target: 'preview' })
		assert.deepEqual([last().path, last().body], ['/load-master-memory', { memoryId: 10, target: 'preview' }])
	})
	test('invalid values are refused before anything is sent', async () => {
		const n = mock.calls.length
		await assert.rejects(() => call('load_screen_memory', { screen: 25, memory: 1, target: 'preview' }))
		await assert.rejects(() => call('load_screen_memory', { screen: 1, memory: 1001, target: 'preview' }))
		await assert.rejects(() => call('load_screen_memory', { screen: 1, memory: 1, target: 'both' }))
		assert.equal(mock.calls.length, n)
		assert.ok(self.logs.some((l) => l.level === 'error'))
	})
	test('set layer source', async () => {
		await call('set_layer_source', { screen: 2, layer: 3, target: 'preview', sourceType: 'input', inputId: 3 })
		assert.deepEqual(
			[last().path, last().body],
			['/screens/2/layers/3/presets/preview/source', { sourceType: 'input', sourceId: 3 }],
		)
		await call('set_layer_source', { screen: 1, layer: 1, target: 'program', sourceType: 'none' })
		assert.deepEqual(last().body, { sourceType: 'none' })
	})
	test('set background set (0 = none)', async () => {
		await call('set_background_source', { screen: 2, target: 'preview', backgroundSet: 8 })
		assert.deepEqual(
			[last().path, last().body],
			['/screens/2/background-layer/presets/preview/source', { sourceType: 'background-set', sourceId: 8 }],
		)
		await call('set_background_source', { screen: 2, target: 'preview', backgroundSet: 0 })
		assert.deepEqual(last().body, { sourceType: 'none' })
	})
	test('set aux layer source', async () => {
		await call('set_aux_layer_source', { aux: 2, layer: 1, target: 'preview', sourceType: 'image', imageId: 24 })
		assert.deepEqual(
			[last().path, last().body],
			['/auxiliary-screens/2/layers/1/presets/preview/source', { sourceType: 'image', sourceId: 24 }],
		)
	})
	test('multiviewer memory and widget source', async () => {
		await call('multiviewer_load_memory', { multiviewer: 1, memory: 20 })
		assert.deepEqual([last().path, last().body], ['/multiviewers/1/load-memory', { memoryId: 20 }])
		await call('multiviewer_widget_source', { multiviewer: 2, widget: 10, sourceType: 'input', inputId: 7 })
		assert.deepEqual(
			[last().path, last().body],
			['/multiviewers/2/widgets/10/source', { sourceType: 'input', sourceId: 7 }],
		)
		await call('multiviewer_widget_source', {
			multiviewer: 2,
			widget: 11,
			sourceType: 'screen-preview',
			screenSourceId: 2,
		})
		assert.deepEqual(last().body, { sourceType: 'screen-preview', sourceId: 2 })
	})
	test('audio: mute / unmute single channel and whole group', async () => {
		await call('audio_mute', { group: 'input', deviceId: 1, channel: 2, mode: 'mute' })
		assert.equal(last().path, '/audio/receivers/inputs/1/channels/2/mute')
		assert.deepEqual(
			mock.model.audio['input:1'].map((c) => c.isMuted),
			[false, true],
		)
		await call('audio_mute', { group: 'input', deviceId: 1, channel: 0, mode: 'mute' })
		assert.equal(last().path, '/audio/receivers/inputs/1/channels/mute')
		assert.deepEqual(
			mock.model.audio['input:1'].map((c) => c.isMuted),
			[true, true],
		)
		await call('audio_mute', { group: 'rx-dante', deviceId: 99, channel: 0, mode: 'unmute' })
		assert.equal(last().path, '/audio/receivers/dante/channels/unmute')
	})
	test('audio: toggle reads the current state first', async () => {
		mock.model.audio['output:2'].forEach((c) => (c.isMuted = true))
		await call('audio_mute', { group: 'output', deviceId: 2, channel: 1, mode: 'toggle' })
		assert.equal(last().path, '/audio/transmitters/outputs/2/channels/1/unmute')
		await call('audio_mute', { group: 'output', deviceId: 2, channel: 1, mode: 'toggle' })
		assert.equal(last().path, '/audio/transmitters/outputs/2/channels/1/mute')
		// all channels: one muted, one not -> not all muted -> mute all
		mock.model.audio['output:2'][1].isMuted = false
		await call('audio_mute', { group: 'output', deviceId: 2, channel: 0, mode: 'toggle' })
		assert.equal(last().path, '/audio/transmitters/outputs/2/channels/mute')
		await call('audio_mute', { group: 'output', deviceId: 2, channel: 0, mode: 'toggle' })
		assert.equal(last().path, '/audio/transmitters/outputs/2/channels/unmute')
	})
	test('audio: set channel source', async () => {
		await call('audio_set_source', {
			group: 'output',
			deviceId: 2,
			channel: 5,
			audioSourceType: 'input',
			audioSourceId: 7,
			audioSourceChannel: 4,
		})
		assert.deepEqual(
			[last().path, last().body],
			['/audio/transmitters/outputs/2/channels/5/source', { sourceType: 'input', sourceId: 7, channelId: 4 }],
		)
		await call('audio_set_source', {
			group: 'tx-dante',
			deviceId: 1,
			channel: 32,
			audioSourceType: 'dante',
			audioSourceId: 1,
			audioSourceChannel: 3,
		})
		assert.deepEqual(
			[last().path, last().body],
			['/audio/transmitters/dante/channels/32/source', { sourceType: 'dante', channelId: 3 }],
		)
		await call('audio_set_source', {
			group: 'multiviewer',
			deviceId: 2,
			channel: 5,
			audioSourceType: 'none',
			audioSourceId: 1,
			audioSourceChannel: 1,
		})
		assert.deepEqual(
			[last().path, last().body],
			['/audio/transmitters/multiviewers/2/channels/5/source', { sourceType: 'none' }],
		)
	})
	test('system reboot / shutdown', async () => {
		await call('system_reboot', {})
		assert.equal(last().path, '/system/reboot')
		await call('system_shutdown', { wakeOnLan: true })
		assert.deepEqual([last().path, last().body], ['/system/shutdown', { enableWakeOnLAN: true }])
	})
	test('wake on lan without MAC address fails with a clear message', async () => {
		await assert.rejects(() => call('wake_on_lan', { mac: '' }), /No MAC address/)
		await assert.rejects(() => call('wake_on_lan', { mac: 'zz' }), /not a valid MAC/)
	})
	test('custom request', async () => {
		await call('custom_request', { method: 'POST', path: '/screens/1/take', body: '' })
		assert.equal(last().path, '/screens/1/take')
		await call('custom_request', {
			method: 'POST',
			path: '/screens/1/load-memory',
			body: '{"memoryId": 2, "target": "preview"}',
		})
		assert.deepEqual(last().body, { memoryId: 2, target: 'preview' })
		await assert.rejects(() => call('custom_request', { method: 'POST', path: 'no-slash', body: '' }), /must start/)
		await assert.rejects(() => call('custom_request', { method: 'POST', path: '/x', body: '{oops' }), /valid JSON/)
	})
	test('dropdown choices come from discovery and carry labels', () => {
		const screens = self.actions.load_screen_memory.options.find((o) => o.id === 'screen').choices
		assert.deepEqual(
			screens.map((c) => c.id),
			[1, 2, 3, 4],
		)
		assert.equal(screens[0].label, 'S1 – Main')
		assert.match(screens[3].label, /disabled/)
		const inputs = self.actions.set_layer_source.options.find((o) => o.id === 'inputId').choices
		assert.ok(!inputs.some((c) => c.id === 7), 'input hidden from source lists must not be offered')
	})
	test('every field that is shown conditionally references a field with disableAutoExpression', () => {
		for (const [id, def] of Object.entries(self.actions)) {
			const byId = Object.fromEntries(def.options.map((o) => [o.id, o]))
			for (const o of def.options) {
				for (const ref of (o.isVisibleExpression ?? '').matchAll(/\$\(options:(\w+)\)/g)) {
					assert.ok(byId[ref[1]], `${id}.${o.id} references unknown field ${ref[1]}`)
					assert.equal(
						byId[ref[1]].disableAutoExpression,
						true,
						`${id}.${o.id} references ${ref[1]} which can be an expression`,
					)
				}
			}
		}
	})
})

describe('feedbacks and polling', () => {
	let mock, self
	before(async () => {
		mock = await startMock()
		self = await makeSelf(mock, { pollMs: 40 })
		UpdateFeedbacks(self)
		self.poller.start()
	})
	after(async () => {
		self.poller.stop()
		await mock.close()
	})
	const fb = (id, type, options) => ({
		id,
		type: 'boolean',
		feedbackId: type,
		controlId: 'c',
		options,
		previousOptions: null,
	})
	const run = (id, type, options) =>
		self.feedbacks[type].callback(fb(id, type, options), { signal: new AbortController().signal })
	const settle = () => sleep(150)

	test('first evaluation is false, then the poll fills the cache and notifies the feedback', async () => {
		const opts = { screen: 1, layer: 1, target: 'program', sourceType: 'input', inputId: 3 }
		assert.equal(run('f1', 'layer_source', opts), false)
		await settle()
		assert.equal(run('f1', 'layer_source', opts), true)
		assert.ok(self.changes.some((c) => c.key === 'layer:1:1:program' && c.owners.includes('f1')))
	})
	test('different source / preview target is false', async () => {
		assert.equal(
			run('f2', 'layer_source', { screen: 1, layer: 1, target: 'program', sourceType: 'input', inputId: 4 }),
			false,
		)
		const prev = { screen: 1, layer: 1, target: 'preview', sourceType: 'image', imageId: 1 }
		run('f3', 'layer_source', prev)
		await settle()
		assert.equal(run('f3', 'layer_source', prev), true)
	})
	test('a change on the device is picked up and reported to the owner', async () => {
		const before = self.changes.length
		mock.model.layers['1:1:program'] = { status: 'open', sourceType: 'input', sourceId: 4 }
		await settle()
		assert.equal(
			run('f1', 'layer_source', { screen: 1, layer: 1, target: 'program', sourceType: 'input', inputId: 3 }),
			false,
		)
		assert.ok(self.changes.slice(before).some((c) => c.key === 'layer:1:1:program' && c.owners.includes('f1')))
	})
	test('layer status, background set, aux layer', async () => {
		run('f4', 'layer_status', { screen: 1, layer: 1, target: 'program', status: 'open' })
		run('f5', 'background_source', { screen: 1, target: 'program', backgroundSet: 2 })
		run('f6', 'aux_layer_source', { aux: 1, layer: 1, target: 'program', sourceType: 'none' })
		await settle()
		assert.equal(run('f4', 'layer_status', { screen: 1, layer: 1, target: 'program', status: 'open' }), true)
		assert.equal(run('f4', 'layer_status', { screen: 1, layer: 1, target: 'program', status: 'off' }), false)
		assert.equal(run('f5', 'background_source', { screen: 1, target: 'program', backgroundSet: 2 }), true)
		assert.equal(run('f5', 'background_source', { screen: 1, target: 'program', backgroundSet: 3 }), false)
		assert.equal(run('f6', 'aux_layer_source', { aux: 1, layer: 1, target: 'program', sourceType: 'none' }), true)
	})
	test('input valid / frozen', async () => {
		for (const id of [1, 2, 8]) {
			run(`v${id}`, 'input_valid', { input: id })
			run(`z${id}`, 'input_frozen', { input: id })
		}
		await settle()
		assert.equal(run('v1', 'input_valid', { input: 1 }), true)
		assert.equal(run('v8', 'input_valid', { input: 8 }), false)
		assert.equal(run('z2', 'input_frozen', { input: 2 }), true)
		assert.equal(run('z1', 'input_frozen', { input: 1 }), false)
	})
	test('audio muted / level, including "all channels"', async () => {
		const o = { group: 'rx-dante', deviceId: 1, channel: 0 }
		run('a1', 'audio_muted', o)
		run('a2', 'audio_level', { group: 'input', deviceId: 1, channel: 0 })
		await settle()
		assert.equal(run('a1', 'audio_muted', o), false)
		mock.model.audio['rx-dante'].forEach((c) => (c.isMuted = true))
		await settle()
		assert.equal(run('a1', 'audio_muted', o), true)
		mock.model.audio['rx-dante'][1].isMuted = false
		await settle()
		assert.equal(run('a1', 'audio_muted', o), false, 'not all muted')
		assert.equal(run('a1', 'audio_muted', { ...o, channel: 1 }), true, 'single channel')
		assert.equal(run('a2', 'audio_level', { group: 'input', deviceId: 1, channel: 0 }), true)
	})
	test('invalid options never throw', () => {
		assert.equal(
			run('x1', 'layer_source', { screen: 99, layer: 1, target: 'program', sourceType: 'input', inputId: 1 }),
			false,
		)
		assert.equal(run('x2', 'audio_muted', { group: 'bogus', deviceId: 1, channel: 0 }), false)
	})
	test('unwatching a feedback stops polling its resource', async () => {
		const key = 'auxlayer:1:1:program'
		assert.notEqual(self.poller.get(key), undefined)
		self.poller.unwatch('f6')
		assert.equal(self.poller.get(key), undefined)
		// a key that is still watched by another feedback keeps its value
		self.poller.unwatch('f1')
		assert.notEqual(self.poller.get(layerResource(1, 1, 'program').key), undefined)
		assert.ok(self.poller.watchedCount > 0)
	})
})

describe('poller connection loss', () => {
	test('reports loss after repeated failed polls, not on a single hiccup', async () => {
		const mock = await startMock()
		const self = await makeSelf(mock, { pollMs: 30 })
		self.poller.start()
		await sleep(100)
		assert.ok(!self.changes.includes('LOST'))
		mock.model.failAll = true
		await sleep(900)
		assert.ok(self.changes.includes('LOST'), 'device is gone -> lost')
		self.poller.stop()
		await mock.close()
	})
})

describe('variables and presets', () => {
	let mock, self
	before(async () => {
		mock = await startMock()
		self = await makeSelf(mock)
		UpdateActions(self)
		UpdateFeedbacks(self)
		UpdatePresets(self)
		UpdateVariableDefinitions(self)
	})
	after(() => mock.close())

	test('variables: system info, labels of enabled items only', () => {
		const v = self.variableValues
		assert.equal(v.system_version, '4.2.17')
		assert.equal(v.system_type, 'AQL RS4')
		assert.equal(v.screen_1_label, 'Main')
		assert.equal(v.input_3_label, 'PC')
		assert.equal(v.aux_2_label, 'Rec')
		assert.equal(v.connected, true)
		assert.deepEqual(
			Object.keys(self.variableDefs).sort(),
			variableEntries(self.deviceState)
				.map((e) => e.id)
				.sort(),
		)
	})
	test('presets only reference existing actions and feedbacks, and their actions run', async () => {
		const ids = Object.keys(self.presets)
		assert.ok(ids.length > 10, 'presets generated')
		for (const [id, p] of Object.entries(self.presets)) {
			for (const step of p.steps)
				for (const a of step.down) {
					assert.ok(self.actions[a.actionId], `${id}: unknown action ${a.actionId}`)
					if (a.actionId === 'wake_on_lan') continue // needs a MAC address and the network
					await self.actions[a.actionId].callback({ options: a.options }, { signal: new AbortController().signal })
				}
			for (const f of p.feedbacks) assert.ok(self.feedbacks[f.feedbackId], `${id}: unknown feedback ${f.feedbackId}`)
		}
		// every referenced preset exists
		for (const section of self.presetSections)
			for (const g of section.definitions)
				for (const pid of g.presets) assert.ok(self.presets[pid], `missing preset ${pid}`)
	})
	test('no preset for disabled screens, take-all lists enabled screens only', () => {
		assert.ok(!self.presets.take_screen_4)
		assert.deepEqual(self.presets.take_all_screens.steps[0].down[0].options.screens, [1, 2, 3])
	})
})

describe('status queries', () => {
	let mock, self
	const latencies = []
	before(async () => {
		mock = await startMock()
		self = await makeSelf(mock, { pollMs: 40 })
		self.deviceState.pollInputs = true
		// same wiring as main.ts: internal owners keep the live input status up to date
		const poller = new Poller(
			self.client,
			{
				log: noLog,
				onChange: (key, value, owners) => {
					self.changes.push({ key, value, owners })
					if (key.startsWith('input:')) self.deviceState.liveInputs.set(Number(key.slice(6)), value)
				},
				onLost: () => undefined,
				onLatency: (ms) => latencies.push(ms),
			},
			40,
		)
		self.poller = poller
		for (const [id, i] of self.deviceState.inputs) if (i.isEnabled) poller.watch(`__input:${id}`, inputResource(id))
		UpdateActions(self)
		UpdateFeedbacks(self)
		UpdatePresets(self)
		UpdateVariableDefinitions(self)
		poller.start()
		await sleep(250)
	})
	after(async () => {
		self.poller.stop()
		await mock.close()
	})
	const run = (id, type, options) =>
		self.feedbacks[type].callback(
			{ id, type: 'boolean', feedbackId: type, controlId: 'c', options, previousOptions: null },
			{ signal: new AbortController().signal },
		)
	const settle = () => sleep(150)

	test('internal input watchers are never reported as feedback owners', () => {
		const input = self.changes.filter((c) => c.key === 'input:1')
		assert.ok(input.length > 0, 'input 1 polled')
		assert.ok(input.every((c) => c.owners.length === 0))
	})
	test('heartbeat latency is reported', () => {
		assert.ok(latencies.length > 0)
		assert.ok(latencies.every((ms) => ms >= 0 && ms < 1000))
	})
	test('unwatchPrefix stops polling the internal owners', async () => {
		const p = new Poller(self.client, { log: noLog, onChange: () => undefined, onLost: () => undefined }, 30)
		p.watch('__input:1', inputResource(1))
		p.watch('f1', inputResource(2))
		assert.equal(p.watchedCount, 2)
		p.unwatchPrefix('__input:')
		assert.equal(p.watchedCount, 1)
	})

	test('input status variables and counters', () => {
		const v = self.variableValues
		assert.equal(v.input_1_valid, true)
		assert.equal(v.input_8_valid, false)
		assert.equal(v.input_2_frozen, true)
		assert.equal(v.input_1_status, 'OK')
		assert.equal(v.input_8_status, 'No signal')
		assert.equal(v.input_2_status, 'Frozen')
		assert.equal(v.inputs_total, 8)
		assert.equal(v.inputs_invalid, 1)
		assert.equal(v.inputs_frozen, 1)
		assert.equal(v.inputs_valid, 7)
	})
	test('input variables follow the device', async () => {
		mock.model.invalidInputs.add(1)
		await settle()
		const entries = Object.fromEntries(variableEntries(self.deviceState).map((e) => [e.id, e.value]))
		assert.equal(entries.input_1_status, 'No signal')
		assert.equal(entries.inputs_invalid, 2)
		mock.model.invalidInputs.delete(1)
		await settle()
	})
	test('without input polling there are no input status variables', () => {
		const state = new DeviceState()
		state.inputs = self.deviceState.inputs
		const ids = variableEntries(state).map((e) => e.id)
		assert.ok(ids.includes('latency_ms'))
		assert.ok(!ids.some((i) => i.endsWith('_status') || i.startsWith('inputs_')))
	})
	test('latency variable is defined', () => {
		assert.ok('latency_ms' in self.variableDefs)
	})

	test('any_input_problem reacts to no signal and frozen', async () => {
		assert.equal(run('a1', 'any_input_problem', { problem: 'no-signal' }), true) // input 8
		assert.equal(run('a2', 'any_input_problem', { problem: 'frozen' }), true) // input 2
		mock.model.invalidInputs.delete(8)
		mock.model.frozenInputs.delete(2)
		await settle()
		assert.equal(run('a1', 'any_input_problem', { problem: 'either' }), false)
		mock.model.invalidInputs.add(8)
		mock.model.frozenInputs.add(2)
		await settle()
		assert.equal(run('a1', 'any_input_problem', { problem: 'either' }), true)
	})

	test('screen / aux / multiviewer enabled', async () => {
		run('e1', 'screen_enabled', { screen: 1 })
		run('e2', 'screen_enabled', { screen: 4 })
		run('e3', 'aux_enabled', { aux: 1 })
		run('e4', 'multiviewer_enabled', { multiviewer: 2 })
		await settle()
		assert.equal(run('e1', 'screen_enabled', { screen: 1 }), true)
		assert.equal(run('e2', 'screen_enabled', { screen: 4 }), false)
		assert.equal(run('e3', 'aux_enabled', { aux: 1 }), true) // key is spelled "IsEnabled" by the device
		assert.equal(run('e4', 'multiviewer_enabled', { multiviewer: 2 }), true)
	})
	test('device linked', () => {
		assert.equal(run('l1', 'device_linked', {}), false)
		self.deviceState.system = { ...self.deviceState.system, isLinked: true }
		assert.equal(run('l1', 'device_linked', {}), true)
	})
	test('widget enabled / source, including auxiliary-screen-program', async () => {
		run('w1', 'widget_enabled', { multiviewer: 1, widget: 1 })
		run('w2', 'widget_enabled', { multiviewer: 1, widget: 9 })
		run('w3', 'widget_source', { multiviewer: 1, widget: 1, sourceType: 'input', inputId: 3 })
		run('w4', 'widget_source', {
			multiviewer: 1,
			widget: 2,
			sourceType: 'auxiliary-screen-program',
			auxSourceId: 1,
		})
		await settle()
		assert.equal(run('w1', 'widget_enabled', { multiviewer: 1, widget: 1 }), true)
		assert.equal(run('w2', 'widget_enabled', { multiviewer: 1, widget: 9 }), false) // widget does not exist
		assert.equal(run('w3', 'widget_source', { multiviewer: 1, widget: 1, sourceType: 'input', inputId: 3 }), true)
		assert.equal(run('w3', 'widget_source', { multiviewer: 1, widget: 1, sourceType: 'input', inputId: 4 }), false)
		assert.equal(
			run('w4', 'widget_source', { multiviewer: 1, widget: 2, sourceType: 'auxiliary-screen-program', auxSourceId: 1 }),
			true,
		)
		assert.equal(self.feedbacks.widget_source.options.find((o) => o.id === 'sourceType').choices.length, 7)
	})
	test('background set state', async () => {
		run('b1', 'background_set_state', { screen: 1, backgroundSet: 1, condition: 'valid' })
		run('b2', 'background_set_state', { screen: 1, backgroundSet: 2, condition: 'empty' })
		await settle()
		assert.equal(run('b1', 'background_set_state', { screen: 1, backgroundSet: 1, condition: 'valid' }), true)
		assert.equal(run('b1', 'background_set_state', { screen: 1, backgroundSet: 1, condition: 'empty' }), false)
		assert.equal(run('b2', 'background_set_state', { screen: 1, backgroundSet: 2, condition: 'empty' }), true)
		assert.equal(run('b2', 'background_set_state', { screen: 1, backgroundSet: 2, condition: 'valid' }), false)
	})

	test('value feedbacks return readable text', async () => {
		const layer = { screen: 1, layer: 1, target: 'program' }
		run('t1', 'layer_source_text', layer)
		run('t2', 'layer_status_text', layer)
		run('t3', 'background_source_text', { screen: 1, target: 'program' })
		run('t4', 'input_status_text', { input: 2 })
		run('t5', 'widget_source_text', { multiviewer: 1, widget: 2 })
		run('t6', 'audio_state_text', { group: 'output', deviceId: 2, channel: 0 })
		run('t7', 'audio_state_text', { group: 'input', deviceId: 1, channel: 0 })
		run('t8', 'aux_layer_source_text', { aux: 1, layer: 1, target: 'program' })
		assert.equal(run('t0', 'layer_source_text', { screen: 99, layer: 1, target: 'program' }), '') // invalid -> empty
		await settle()
		assert.equal(run('t1', 'layer_source_text', layer), 'IN3 – PC')
		assert.equal(run('t2', 'layer_status_text', layer), 'open')
		assert.equal(run('t3', 'background_source_text', { screen: 1, target: 'program' }), 'BG2')
		assert.equal(run('t4', 'input_status_text', { input: 2 }), 'Frozen')
		assert.equal(run('t5', 'widget_source_text', { multiviewer: 1, widget: 2 }), 'A1 – Stream')
		assert.equal(run('t6', 'audio_state_text', { group: 'output', deviceId: 2, channel: 0 }), 'Muted')
		assert.equal(run('t7', 'audio_state_text', { group: 'input', deviceId: 1, channel: 0 }), 'Unmuted + level')
		assert.equal(run('t8', 'aux_layer_source_text', { aux: 1, layer: 1, target: 'program' }), 'None')
	})

	test('status presets use value feedbacks as local variables', () => {
		const withVars = Object.entries(self.presets).filter(([, p]) => p.localVariables?.length)
		assert.ok(withVars.length >= 2)
		for (const [id, p] of withVars)
			for (const lv of p.localVariables) {
				assert.equal(lv.variableType, 'feedback')
				assert.ok(self.feedbacks[lv.feedbackId], `${id}: unknown feedback ${lv.feedbackId}`)
				assert.equal(self.feedbacks[lv.feedbackId].type, 'value', `${id}: local variable needs a value feedback`)
				assert.ok(p.style.text.includes(`$(local:${lv.variableName})`), `${id}: text uses the variable`)
			}
		assert.ok(self.presets.status_layer_source_1)
		assert.ok(!self.presets.status_layer_source_4, 'disabled screen')
		assert.ok(self.presetSections.some((s) => s.id === 'status'))
	})
})

describe('AWJ connection', () => {
	let rest, awj
	before(async () => {
		rest = await startMock()
		awj = await startAwjMock()
	})
	after(async () => {
		await rest.close()
		await awj.close()
	})

	const hooks = (log) => ({ onMessage: () => undefined, onClose: () => undefined, log: log ?? noLog })

	test('T-bar logic: program is slot A at DOWN and slot B at UP', () => {
		assert.equal(slotFor('AT_DOWN', 'program'), 'A')
		assert.equal(slotFor('AT_DOWN', 'preview'), 'B')
		assert.equal(slotFor('AT_UP', 'program'), 'B')
		assert.equal(slotFor('AT_UP', 'preview'), 'A')
		assert.equal(slotFor(undefined, 'program'), undefined)
	})
	test('freeze table of the guide', () => {
		// at DOWN: ["UP"] frozen on preview, ["DOWN"] frozen on program
		assert.equal(frozenOn(['DOWN'], 'AT_DOWN', 'program'), true)
		assert.equal(frozenOn(['DOWN'], 'AT_DOWN', 'preview'), false)
		assert.equal(frozenOn(['UP'], 'AT_DOWN', 'preview'), true)
		// at UP: ["UP"] frozen on program, ["DOWN"] frozen on preview
		assert.equal(frozenOn(['UP'], 'AT_UP', 'program'), true)
		assert.equal(frozenOn(['DOWN'], 'AT_UP', 'preview'), true)
		assert.equal(frozenOn(['DOWN'], 'AT_UP', 'program'), false)
		assert.equal(frozenOn(['DOWN', 'UP'], 'AT_UP', 'program'), true)
		assert.equal(frozenOn([], 'AT_DOWN', 'program'), false)
		assert.equal(frozenOn(undefined, 'AT_DOWN', 'program'), false)
	})

	test('client: get, error for an unknown path, write', async () => {
		const client = new AwjClient({ host: '127.0.0.1', port: awj.port }, hooks())
		await client.connect()
		const path = 'DeviceObject/masterPresetBank/status/lastUsed/$presetMode/@items/PROGRAM/@props/memoryId'
		assert.equal(await client.get(path), 4)
		await assert.rejects(client.get('DeviceObject/nothing/here'), /E12/)
		client.set('DeviceObject/test/@props/x', 'hello')
		await sleep(50)
		assert.deepEqual(awj.writes.at(-1), { path: 'DeviceObject/test/@props/x', value: 'hello' })
		client.close()
		assert.throws(() => client.set('a', 1), /not established/)
	})
	test('client: frames split across TCP chunks are put together', async () => {
		awj.state.chunked = true
		try {
			const client = new AwjClient({ host: '127.0.0.1', port: awj.port }, hooks())
			await client.connect()
			const path = 'DeviceObject/masterPresetBank/status/lastUsed/$presetMode/@items/PREVIEW/@props/memoryId'
			const other = 'DeviceObject/masterPresetBank/status/lastUsed/$presetMode/@items/PROGRAM/@props/memoryId'
			const [a, b, c] = await Promise.all([client.get(path), client.get(other), client.get(path)])
			assert.deepEqual([a, b, c], [6, 4, 6])
			client.close()
		} finally {
			awj.state.chunked = false
		}
	})
	test('client: a silent device ends in a timeout, a missing port in an error', async () => {
		awj.state.silent = true
		const client = new AwjClient({ host: '127.0.0.1', port: awj.port }, hooks())
		await client.connect()
		await assert.rejects(client.get('DeviceObject/x', 80), /No answer/)
		client.close()
		awj.state.silent = false
		const nobody = new AwjClient({ host: '127.0.0.1', port: 1 }, hooks())
		await assert.rejects(nobody.connect())
	})
	test('client: reports a connection closed by the device', async () => {
		let closed = ''
		const client = new AwjClient(
			{ host: '127.0.0.1', port: awj.port },
			{ ...hooks(), onClose: (reason) => (closed = reason) },
		)
		await client.connect()
		awj.dropClients()
		await sleep(80)
		assert.ok(closed)
		assert.equal(client.connected, false)
	})

	describe('store, feedbacks, variables and actions', () => {
		let self, client, stale
		const changes = []
		before(async () => {
			self = await makeSelf(rest)
			self.deviceState.useAwj = true
			stale = 0
			self.awjStore = new AwjStore(
				{
					log: noLog,
					onChange: (key, value, owners) => {
						changes.push({ key, value, owners })
						const m = /^awj:timer:(\d+):label$/.exec(key) // what main.ts does with timer names
						if (m && typeof value === 'string') self.deviceState.timerLabels.set(Number(m[1]), value)
					},
					onStale: () => stale++,
				},
				60_000, // verification reads effectively off: these tests must work from pushes alone
				200,
			)
			self.deviceState.awjGet = (k) => self.awjStore.get(k)
			client = new AwjClient(
				{ host: '127.0.0.1', port: awj.port },
				{ ...hooks(), onMessage: (p, v) => self.awjStore.handleMessage(p, v) },
			)
			await client.connect()
			self.deviceState.awjConnected = true
			self.awjSet = (p, v) => client.set(p, v)
			self.awjGetValue = (p) => client.get(p)
			self.thumbnails = new ThumbnailService(self.client, { onUpdate: () => undefined, log: noLog }, 50, 30)
			for (const [kind, id] of [
				['S', 1],
				['S', 2],
				['A', 1],
			])
				self.awjStore.watchSet(`__mem:${kind}${id}`, memoryResources(kind, id))
			for (let t = 1; t <= 4; t++)
				self.awjStore.watchSet(`__timer:${t}`, [
					timerStateResource(t),
					timerLabelResource(t),
					timerTypeResource(t),
					timerValueResource(t),
				])
			self.awjStore.watchSet('__mem:master', [masterMemoryResource('program'), masterMemoryResource('preview')])
			self.awjStore.attach(client)
			UpdateActions(self)
			UpdateFeedbacks(self)
			UpdatePresets(self)
			UpdateVariableDefinitions(self)
			await sleep(200)
		})
		after(async () => {
			self.awjStore.stop()
			client.close()
			self.thumbnails.stop()
		})
		const fbEvent = (id, type, options) => ({
			id,
			type: 'boolean',
			feedbackId: type,
			controlId: 'c',
			options,
			previousOptions: null,
		})
		const run = (id, type, options) =>
			self.feedbacks[type].callback(fbEvent(id, type, options), { signal: new AbortController().signal })
		const act = (type, options) => self.actions[type].callback({ options }, { signal: new AbortController().signal })

		test('the store subscribes exactly the watched paths', () => {
			assert.ok(awj.subscriptions.length >= 10)
			assert.ok(awj.subscriptions.every((p) => p.startsWith('DeviceObject/')))
		})
		test('loaded memories follow the T-bar position', () => {
			const get = (k) => self.awjStore.get(k)
			assert.equal(loadedMemory(get, 'S', 1, 'program'), 3) // at DOWN program is slot A
			assert.equal(loadedMemory(get, 'S', 1, 'preview'), 5)
			assert.equal(loadedMemory(get, 'S', 2, 'program'), 9) // at UP program is slot B
			assert.equal(loadedMemory(get, 'S', 2, 'preview'), 7)
			assert.equal(loadedMemory(get, 'A', 1, 'program'), 2)
			assert.equal(loadedMemory(get, 'A', 1, 'preview'), undefined) // id 0 = nothing loaded
		})
		test('variables', () => {
			const v = Object.fromEntries(variableEntries(self.deviceState).map((e) => [e.id, e.value]))
			assert.equal(v.awj_connected, true)
			assert.equal(v.screen_1_program_memory, 3)
			assert.equal(v.screen_1_preview_memory, 5)
			assert.equal(v.screen_2_program_memory, 9)
			assert.equal(v.aux_1_program_memory, 2)
			assert.equal(v.aux_1_preview_memory, '')
			assert.equal(v.master_program_memory, 4)
			assert.equal(v.master_preview_memory, 6)
			assert.ok('screen_1_program_memory' in self.variableDefs)
		})
		test('memory feedbacks', async () => {
			const watch = [
				['m1', 'screen_memory_loaded', { screen: 1, target: 'program', memory: 3 }],
				['m2', 'screen_memory_loaded', { screen: 1, target: 'preview', memory: 3 }],
				['m3', 'aux_memory_loaded', { aux: 1, target: 'program', memory: 2 }],
				['m4', 'master_memory_loaded', { target: 'preview', memory: 6 }],
				['m5', 'screen_memory_text', { screen: 2, target: 'program' }],
				['m6', 'aux_memory_text', { aux: 1, target: 'preview' }],
				['m7', 'master_memory_text', { target: 'program' }],
			]
			for (const [id, type, o] of watch) run(id, type, o)
			await sleep(150)
			const [m1, m2, m3, m4, m5, m6, m7] = watch.map(([id, type, o]) => run(id, type, o))
			assert.equal(m1, true)
			assert.equal(m2, false)
			assert.equal(m3, true)
			assert.equal(m4, true)
			assert.equal(m5, '9')
			assert.equal(m6, '')
			assert.equal(m7, '4')
		})
		test('layer frozen', async () => {
			const cases = [
				['z1', { screen: 1, layer: 1, target: 'program' }, true],
				['z2', { screen: 1, layer: 1, target: 'preview' }, false],
				['z3', { screen: 1, layer: 2, target: 'program' }, false],
				['z4', { screen: 2, layer: 1, target: 'program' }, true],
				['z5', { screen: 2, layer: 1, target: 'preview' }, true],
			]
			for (const [id, o] of cases) run(id, 'layer_frozen', o)
			await sleep(150)
			for (const [id, o, expected] of cases) assert.equal(run(id, 'layer_frozen', o), expected, id)
		})
		test('a push changes the value at once and notifies the feedback owners', async () => {
			const before = changes.length
			awj.change('DeviceObject/$screenAuxGroup/@items/S1/status/@props/transition', 'AT_UP') // someone moved the T-bar
			await sleep(100)
			assert.equal(run('m1', 'screen_memory_loaded', { screen: 1, target: 'program', memory: 5 }), true)
			assert.equal(run('z1', 'layer_frozen', { screen: 1, layer: 1, target: 'program' }), false)
			const seen = changes.slice(before).filter((c) => c.key === 'awj:transition:S1')
			assert.ok(seen.length > 0)
			assert.ok(seen.some((c) => c.owners.includes('m1') || c.owners.includes('z1')))
			assert.ok(
				seen.every((c) => !c.owners.some((o) => o.startsWith('__'))),
				'variables are no feedback owners',
			)
			awj.change('DeviceObject/$screenAuxGroup/@items/S1/status/@props/transition', 'AT_DOWN')
			await sleep(60)
		})
		test('a feedback that is removed stops being watched', () => {
			const count = self.awjStore.watchedCount
			self.awjStore.unwatch('m1')
			self.awjStore.unwatch('z1')
			assert.ok(self.awjStore.watchedCount <= count)
		})

		test('timer variables and feedbacks', async () => {
			const v = Object.fromEntries(variableEntries(self.deviceState).map((e) => [e.id, e.value]))
			assert.deepEqual(
				[1, 2, 3, 4].map((t) => v[`timer_${t}_state`]),
				['Stopped', 'Running', 'Elapsed', 'Paused'],
			)
			assert.ok('timer_1_state' in self.variableDefs)
			run('ts1', 'timer_state', { timer: 2, state: 'RUNNING' })
			run('ts2', 'timer_state_text', { timer: 4 })
			await sleep(100)
			assert.equal(run('ts1', 'timer_state', { timer: 2, state: 'RUNNING' }), true)
			assert.equal(run('ts1', 'timer_state', { timer: 2, state: 'PAUSED' }), false)
			assert.equal(run('ts2', 'timer_state_text', { timer: 4 }), 'Paused')
			assert.equal(run('ts3', 'timer_state', { timer: 9, state: 'RUNNING' }), false)
			// somebody starts timer 1 on the device -> pushed
			awj.change('DeviceObject/$timer/@items/TIMER_1/status/@props/state', 'RUNNING')
			await sleep(80)
			assert.equal(run('ts4', 'timer_state_text', { timer: 1 }), 'Running')
			awj.change('DeviceObject/$timer/@items/TIMER_1/status/@props/state', 'IDLE')
			await sleep(60)
		})
		test('timer names from the device are used in dropdowns, variables and presets', () => {
			assert.deepEqual(
				timerChoices(self.deviceState).map((c) => c.label),
				['Timer 1 – Opening', 'Timer 2', 'Timer 3 – Speaker 3', 'Timer 4'],
			)
			const v = Object.fromEntries(variableEntries(self.deviceState).map((e) => [e.id, e.value]))
			assert.equal(v.timer_1_label, 'Opening')
			assert.equal(v.timer_2_label, '')
			assert.ok('timer_3_label' in self.variableDefs)
			UpdateActions(self)
			UpdateFeedbacks(self)
			UpdatePresets(self)
			const labels = (field) => field.choices.map((c) => c.label)
			assert.deepEqual(
				labels(self.actions.timer_transport.options[0]),
				labels({ choices: timerChoices(self.deviceState) }),
			)
			assert.ok(self.feedbacks.timer_state.options[0].choices.some((c) => c.label === 'Timer 1 – Opening'))
			assert.ok(self.presets.timer_1_start_pause.style.text.startsWith('TIMER 1\\nOpening'))
			assert.ok(self.presets.timer_2_stop.style.text.startsWith('TIMER 2\\n'))
			assert.ok(!self.presets.timer_2_stop.style.text.includes('undefined'))
		})
		test('a renamed timer is picked up from the push', async () => {
			awj.change('DeviceObject/$timer/@items/TIMER_2/control/@props/label', 'Break')
			await sleep(80)
			assert.equal(self.deviceState.timerLabel(2), 'Break')
			assert.equal(timerChoices(self.deviceState)[1].label, 'Timer 2 – Break')
			awj.change('DeviceObject/$timer/@items/TIMER_2/control/@props/label', '')
			await sleep(60)
		})
		test('timer time is formatted as mm:ss', () => {
			assert.equal(formatTimerMs(0), '00:00')
			assert.equal(formatTimerMs(59999), '00:59')
			assert.equal(formatTimerMs(65000), '01:05')
			assert.equal(formatTimerMs(3725000), '1:02:05')
			assert.equal(formatTimerMs(-125000), '-02:05')
			assert.equal(formatTimerMs(-400), '00:00')
			assert.equal(formatTimerMs(300000, 'COUNTDOWN'), '05:00')
			assert.equal(formatTimerMs(300000, 'STOPWATCH'), '05:00')
			// time of day: milliseconds since midnight, always with hours
			assert.equal(formatTimerMs(47109000, 'CURRENTTIME'), '13:05:09')
			assert.equal(formatTimerMs(0, 'CURRENTTIME'), '00:00:00')
			assert.equal(formatTimerMs(86_400_000 + 61000, 'CURRENTTIME'), '00:01:01')
			assert.equal(formatTimerMs(undefined), '')
			assert.equal(formatTimerMs('x'), '')
			assert.equal(timerValueResource(1).parse('65000'), 65000)
			assert.equal(timerValueResource(1).parse(null), undefined)
		})
		test('timer time: variables, feedback text and live updates; empty when the device does not report it', async () => {
			const v = () => Object.fromEntries(variableEntries(self.deviceState).map((e) => [e.id, e.value]))
			assert.equal(v().timer_2_time, '01:05')
			assert.equal(v().timer_2_ms, 65000)
			assert.equal(v().timer_1_time, '') // the mock has no value for timer 1
			assert.equal(v().timer_1_ms, '')
			assert.deepEqual(
				[1, 2, 3, 4].map((t) => v()[`timer_${t}_type`]),
				['Countdown', 'Count up', 'Time', ''],
			)
			assert.equal(v().timer_3_time, '13:05:09')
			run('tt3', 'timer_time_text', { timer: 3 })
			await sleep(80)
			assert.equal(run('tt3', 'timer_time_text', { timer: 3 }), '13:05:09')
			assert.ok('timer_2_time' in self.variableDefs && 'timer_2_ms' in self.variableDefs)
			run('tt1', 'timer_time_text', { timer: 2 })
			await sleep(80)
			assert.equal(run('tt1', 'timer_time_text', { timer: 2 }), '01:05')
			awj.change('DeviceObject/$timer/@items/TIMER_2/status/@props/value', 125000)
			await sleep(80)
			assert.equal(run('tt1', 'timer_time_text', { timer: 2 }), '02:05')
			assert.equal(v().timer_2_time, '02:05')
			assert.equal(run('tt2', 'timer_time_text', { timer: 9 }), '')
			awj.change('DeviceObject/$timer/@items/TIMER_2/status/@props/value', 65000)
			await sleep(60)
		})
		test('timer start / stop / pause pulse the command', async () => {
			const cmdPath = (t, c) => `DeviceObject/$timer/@items/TIMER_${t}/control/@props/${c}`
			awj.writes.length = 0
			await act('timer_transport', { timer: 1, cmd: 'start' })
			await act('timer_transport', { timer: 2, cmd: 'pause' })
			await act('timer_transport', { timer: 3, cmd: 'stop' })
			await sleep(60)
			assert.deepEqual(awj.writes, [
				{ path: cmdPath(1, 'xStart'), value: false },
				{ path: cmdPath(1, 'xStart'), value: true },
				{ path: cmdPath(2, 'xPause'), value: false },
				{ path: cmdPath(2, 'xPause'), value: true },
				{ path: cmdPath(3, 'xStop'), value: false },
				{ path: cmdPath(3, 'xStop'), value: true },
			])
		})
		test('timer toggles decide from the state read at that moment', async () => {
			const cmdPath = (t, c) => `DeviceObject/$timer/@items/TIMER_${t}/control/@props/${c}`
			const last = () => awj.writes.at(-1).path
			await act('timer_transport', { timer: 1, cmd: 'toggle_pause' }) // stopped -> start
			await sleep(40)
			assert.equal(last(), cmdPath(1, 'xStart'))
			await act('timer_transport', { timer: 2, cmd: 'toggle_pause' }) // running -> pause
			await sleep(40)
			assert.equal(last(), cmdPath(2, 'xPause'))
			await act('timer_transport', { timer: 2, cmd: 'toggle_stop' }) // running -> stop
			await sleep(40)
			assert.equal(last(), cmdPath(2, 'xStop'))
			await act('timer_transport', { timer: 3, cmd: 'toggle_stop' }) // elapsed -> stop
			await sleep(40)
			assert.equal(last(), cmdPath(3, 'xStop'))
			await act('timer_transport', { timer: 4, cmd: 'toggle_pause' }) // paused -> start (resume)
			await sleep(40)
			assert.equal(last(), cmdPath(4, 'xStart'))
			await assert.rejects(act('timer_transport', { timer: 5, cmd: 'start' }), /between 1 and 4/)
			await assert.rejects(act('timer_transport', { timer: 1, cmd: 'rewind' }), /Unknown timer command/)
		})
		test('timer presets use existing actions and feedbacks', () => {
			assert.ok(self.presets.timer_1_start_pause)
			assert.ok(self.presets.timer_4_stop)
			assert.equal(self.presets.timer_2_start_pause.steps[0].down[0].actionId, 'timer_transport')
			assert.ok(self.presetSections.some((sec) => sec.id === 'timers'))
		})

		test('keying actions write to the slot that is program / preview', async () => {
			await act('layer_keying_source', { screen: 1, layer: 1, target: 'program', slot: 2 })
			await act('layer_keying_source', { screen: 1, layer: 1, target: 'preview', slot: 3 })
			await act('layer_keying_source', { screen: 2, layer: 1, target: 'program', slot: 4 }) // S2 is at UP
			await sleep(50)
			const w = awj.writes.filter((x) => x.path.endsWith('keying/@props/source'))
			assert.deepEqual(w.at(-3), {
				path: 'DeviceObject/$screen/@items/S1/$preset/@items/A/$layer/@items/1/keying/@props/source',
				value: 'SLOT_2',
			})
			assert.equal(
				w.at(-2).path,
				'DeviceObject/$screen/@items/S1/$preset/@items/B/$layer/@items/1/keying/@props/source',
			)
			assert.equal(
				w.at(-1).path,
				'DeviceObject/$screen/@items/S2/$preset/@items/B/$layer/@items/1/keying/@props/source',
			)
		})
		test('keying on / off / toggle', async () => {
			const path = 'DeviceObject/$screen/@items/S1/$preset/@items/A/$layer/@items/1/keying/@props/enable'
			await act('layer_keying_enable', { screen: 1, layer: 1, target: 'program', mode: 'toggle' })
			await sleep(40)
			assert.equal(awj.model.get(path), true)
			await act('layer_keying_enable', { screen: 1, layer: 1, target: 'program', mode: 'toggle' })
			await sleep(40)
			assert.equal(awj.model.get(path), false)
			await act('layer_keying_enable', { screen: 1, layer: 1, target: 'program', mode: 'on' })
			await sleep(40)
			assert.equal(awj.model.get(path), true)
		})
		test('backup actions', async () => {
			await act('input_backup_trigger', { input: 9, slot: '1' })
			await act('input_backup_trigger', { input: 9, slot: 'NONE' })
			await act('input_backup_auto', { input: 9, enabled: true })
			await act('background_backup_trigger', { screen: 2, backgroundSet: 1, slot: '2' })
			await act('background_backup_auto', { screen: 2, backgroundSet: 3, enabled: false })
			await act('group_backup_trigger', { group: 4, slot: '2' })
			await act('group_backup_auto', { group: 2, enabled: true })
			await sleep(60)
			const last = awj.writes.slice(-7)
			assert.deepEqual(last, [
				{ path: 'DeviceObject/$input/@items/IN_9/backup/control/@props/xSelectSlot', value: '1' },
				{ path: 'DeviceObject/$input/@items/IN_9/backup/control/@props/xSelectSlot', value: 'NONE' },
				{ path: 'DeviceObject/$input/@items/IN_9/backup/control/@props/enableAutoSelect', value: true },
				{
					path: 'DeviceObject/preconfig/backgrounds/$screen/@items/S2/$backgroundSet/@items/1/backup/control/@props/xSelectSlot',
					value: '2',
				},
				{
					path: 'DeviceObject/preconfig/backgrounds/$screen/@items/S2/$backgroundSet/@items/3/backup/control/@props/enableAutoSelect',
					value: false,
				},
				{ path: 'DeviceObject/backup/$group/@items/GROUP_4/control/@props/xSelectSlot', value: '2' },
				{ path: 'DeviceObject/backup/$group/@items/GROUP_2/control/@props/enableAutoSelect', value: true },
			])
			await assert.rejects(act('input_backup_trigger', { input: 9, slot: '3' }), /NONE, 1 or 2/)
		})
		test('custom AWJ command', async () => {
			await act('awj_command', { op: 'replace', path: 'DeviceObject/custom/@props/x', value: '"SLOT_2"' })
			await sleep(40)
			assert.deepEqual(awj.writes.at(-1), { path: 'DeviceObject/custom/@props/x', value: 'SLOT_2' })
			await assert.rejects(
				act('awj_command', { op: 'replace', path: 'DeviceObject/x', value: 'SLOT_2' }),
				/not valid JSON/,
			)
			await act('awj_command', { op: 'get', path: 'DeviceObject/custom/@props/x', value: '' })
			assert.ok(self.logs.some((l) => l.message.includes('AWJ get DeviceObject/custom/@props/x -> "SLOT_2"')))
		})
		test('without the connection actions fail with a clear message', async () => {
			const lonely = await makeSelf(rest)
			lonely.awjSet = () => {
				throw new Error('The AWJ connection is not established. Enable it ...')
			}
			lonely.awjGetValue = async () => {
				throw new Error('The AWJ connection is not established. Enable it ...')
			}
			UpdateActions(lonely)
			await assert.rejects(
				lonely.actions.input_backup_auto.callback({ options: { input: 1, enabled: true } }, {}),
				/AWJ connection is not established/,
			)
		})

		test('presets for memories, connection state and thumbnails only reference what exists', () => {
			assert.ok(self.presets.status_screen_memory_1)
			assert.ok(self.presets.status_awj_connected)
			assert.ok(self.presets.thumbnail_inputs_1)
			assert.ok(self.presets.thumbnail_timers_4)
			for (const [id, p] of Object.entries(self.presets)) {
				for (const f of p.feedbacks) assert.ok(self.feedbacks[f.feedbackId], `${id}: ${f.feedbackId}`)
				for (const lv of p.localVariables ?? []) {
					assert.equal(self.feedbacks[lv.feedbackId]?.type, 'value', `${id}: ${lv.feedbackId}`)
					assert.ok(p.style.text.includes(`$(local:${lv.variableName})`))
				}
			}
			for (const section of self.presetSections)
				for (const g of section.definitions) for (const pid of g.presets) assert.ok(self.presets[pid], pid)
		})

		test('a dead connection is noticed: no answers in several rounds -> stale', async () => {
			const store = new AwjStore({ log: noLog, onChange: () => undefined, onStale: () => stale++ }, 60, 40)
			const c = new AwjClient({ host: '127.0.0.1', port: awj.port }, hooks())
			await c.connect()
			store.watchSet('__x', memoryResources('S', 1))
			store.attach(c)
			await sleep(150)
			assert.equal(stale, 0, 'answers keep it alive')
			awj.state.silent = true
			await sleep(700)
			awj.state.silent = false
			assert.ok(stale >= 1)
			store.stop()
			c.close()
		})
	})
})

describe('thumbnails', () => {
	let rest, self
	before(async () => {
		rest = await startMock()
		self = await makeSelf(rest)
	})
	after(() => rest.close())

	test('pictures are loaded one after the other with a gap and reported once', async () => {
		const updates = []
		const service = new ThumbnailService(self.client, { onUpdate: (o) => updates.push(o), log: noLog }, 1000, 60)
		assert.equal(service.watch('t1', 'inputs', 1), undefined) // nothing yet
		service.watch('t2', 'images', 2)
		service.watch('t3', 'timers', 4)
		service.watch('bad', 'inputs', 99) // 404 on the device
		service.start()
		await sleep(600)
		service.stop()
		assert.ok(rest.snapshots.length >= 4)
		const gaps = rest.snapshots.slice(1, 4).map((s, i) => s.at - rest.snapshots[i].at)
		assert.ok(
			gaps.every((g) => g >= 50),
			`gap between requests: ${gaps}`,
		)
		assert.deepEqual(updates.flat().sort(), ['t1', 't2', 't3'])
		const png = service.watch('t1', 'inputs', 1)
		assert.ok(png && Buffer.from(png, 'base64').subarray(1, 4).toString() === 'PNG')
		assert.equal(service.watch('bad', 'inputs', 99), undefined)
	})
	test('pictures are refreshed after the refresh time, but only reported when they changed', async () => {
		rest.snapshots.length = 0
		const updates = []
		const service = new ThumbnailService(self.client, { onUpdate: (o) => updates.push(o), log: noLog }, 100, 30)
		service.watch('t1', 'inputs', 1)
		service.start()
		await sleep(450)
		assert.ok(rest.snapshots.length >= 3, 'refreshed several times')
		assert.equal(updates.length, 1, 'same picture -> one update')
		// the picture changes on the device
		rest.model.png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8AARAAGAwEB/uXp4QAAAABJRU5ErkJggg=='
		await sleep(300)
		assert.equal(updates.length, 2)
		service.stop()
	})
	test('an unwatched picture is no longer loaded', async () => {
		rest.snapshots.length = 0
		const service = new ThumbnailService(self.client, { onUpdate: () => undefined, log: noLog }, 50, 20)
		service.watch('t1', 'inputs', 1)
		service.unwatch('t1')
		service.start()
		await sleep(200)
		service.stop()
		assert.equal(rest.snapshots.length, 0)
	})
	test('thumbnail feedback returns a png64 once the picture is there', async () => {
		const s = await makeSelf(rest)
		s.thumbnails = new ThumbnailService(s.client, { onUpdate: () => undefined, log: noLog }, 100, 20)
		s.awjStore = { watchSet: () => undefined, unwatch: () => undefined }
		UpdateFeedbacks(s)
		const call = (options) =>
			s.feedbacks.thumbnail.callback(
				{ id: 'th', type: 'advanced', feedbackId: 'thumbnail', controlId: 'c', options, previousOptions: null },
				{ signal: new AbortController().signal },
			)
		assert.deepEqual(call({ kind: 'inputs', number: 2 }), {})
		s.thumbnails.start()
		await sleep(150)
		const result = call({ kind: 'inputs', number: 2 })
		assert.ok(result.png64)
		assert.deepEqual(call({ kind: 'bogus', number: 1 }), {})
		assert.deepEqual(call({ kind: 'timers', number: 9 }), {})
		s.thumbnails.stop()
	})
	test('getBinary logs in again when the session expired', async () => {
		const locked = await startMock({ password: 'secret' })
		const client = new AquilonClient({ host: '127.0.0.1', port: locked.port, password: 'secret' }, noLog)
		await client.login()
		locked.expireTokens()
		const data = await client.getBinary('/api/device/snapshots/inputs/1')
		assert.equal(data.subarray(1, 4).toString(), 'PNG')
		assert.equal(locked.logins, 2)
		await locked.close()
	})
})
