import * as dgram from 'node:dgram'
import type {
	CompanionActionDefinitions,
	CompanionInputFieldDropdown,
	CompanionInputFieldNumber,
} from '@companion-module/base'
import {
	AUDIO_GROUP_CHOICES,
	TARGET_CHOICES,
	auxChoices,
	first,
	inputChoices,
	multiviewerChoices,
	screenChoices,
	timerChoices,
} from './choices.js'
import {
	layerPresetPath,
	slotFor,
	timerCommandPath,
	timerStateResource,
	transitionResource,
	type TimerCommand,
	type Transition,
} from './awjresources.js'
import { num } from './fields.js'
import type ModuleInstance from './main.js'
import { AUDIO_SOURCE_GROUPS, audioBase, parseAudioChannels } from './resources.js'
import { resolveSource, sourceFields, type SourceOptions } from './sources.js'
import { LIMITS, type AudioGroup } from './types.js'

export type ActionsSchema = {
	take: { options: { screens: number[]; auxScreens: number[] } }
	load_screen_memory: { options: { screen: number; memory: number; target: string } }
	load_aux_memory: { options: { aux: number; memory: number; target: string } }
	load_master_memory: { options: { memory: number; target: string } }
	set_layer_source: { options: { screen: number; layer: number; target: string } & SourceOptions }
	set_background_source: { options: { screen: number; target: string; backgroundSet: number } }
	set_aux_layer_source: { options: { aux: number; layer: number; target: string } & SourceOptions }
	multiviewer_load_memory: { options: { multiviewer: number; memory: number } }
	multiviewer_widget_source: { options: { multiviewer: number; widget: number } & SourceOptions }
	audio_mute: { options: { group: string; deviceId: number; channel: number; mode: string } }
	audio_set_source: {
		options: {
			group: string
			deviceId: number
			channel: number
			audioSourceType: string
			audioSourceId: number
			audioSourceChannel: number
		}
	}
	system_reboot: { options: Record<string, never> }
	system_shutdown: { options: { wakeOnLan: boolean } }
	wake_on_lan: { options: { mac: string } }
	custom_request: { options: { method: string; path: string; body: string } }
	refresh_device: { options: Record<string, never> }
	layer_keying_source: { options: { screen: number; layer: number; target: string; slot: number } }
	layer_keying_enable: { options: { screen: number; layer: number; target: string; mode: string } }
	input_backup_trigger: { options: { input: number; slot: string } }
	input_backup_auto: { options: { input: number; enabled: boolean } }
	background_backup_trigger: { options: { screen: number; backgroundSet: number; slot: string } }
	background_backup_auto: { options: { screen: number; backgroundSet: number; enabled: boolean } }
	group_backup_trigger: { options: { group: number; slot: string } }
	group_backup_auto: { options: { group: number; enabled: boolean } }
	awj_command: { options: { op: string; path: string; value: string } }
	timer_transport: { options: { timer: number; cmd: string } }
}

const BACKUP_SLOTS = [
	{ id: 'NONE', label: 'None (back to the normal source)' },
	{ id: '1', label: 'Backup 1' },
	{ id: '2', label: 'Backup 2' },
]
const backupSlot = (value: unknown): string => {
	if (BACKUP_SLOTS.some((c) => c.id === String(value))) return String(value)
	throw new Error(`Backup must be NONE, 1 or 2 (got "${String(value)}")`)
}
/** The guide shows group backups 1 to 4 only; the real maximum is not documented. */
const MAX_BACKUP_GROUPS = 32

/** Validates a numeric option (values may also come from expressions / variables). */
export function int(value: unknown, name: string, min: number, max: number): number {
	const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
	if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
		throw new Error(`${name} must be a whole number between ${min} and ${max} (got "${String(value)}")`)
	}
	return n
}

const target = (value: unknown): 'preview' | 'program' => {
	if (value === 'preview' || value === 'program') return value
	throw new Error(`Target must be "preview" or "program" (got "${String(value)}")`)
}

const audioGroup = (value: unknown): AudioGroup => {
	if (AUDIO_GROUP_CHOICES.some((c) => c.id === value)) return value as AudioGroup
	throw new Error(`Unknown audio group "${String(value)}"`)
}

/** Groups that need a device number (input / output / multiviewer) */
const needsDevice = (group: AudioGroup): boolean => group !== 'rx-dante' && group !== 'tx-dante'

/** Same message in the log and for the caller: failed actions are visible in the module log. */
async function run(self: ModuleInstance, name: string, fn: () => Promise<unknown>): Promise<void> {
	try {
		await fn()
		self.poller?.nudge()
	} catch (e) {
		self.log('error', `${name}: ${e instanceof Error ? e.message : String(e)}`)
		throw e
	}
}

/** Sends a Wake-on-LAN magic packet (UDP broadcast, port 9). */
export function magicPacket(mac: string): Buffer {
	const parts = mac.match(/[0-9a-f]{2}/gi)
	if (!parts || parts.length !== 6 || mac.replace(/[0-9a-f:.\-\s]/gi, '') !== '') {
		throw new Error(`"${mac}" is not a valid MAC address (expected format 00:25:90:3D:11:4A)`)
	}
	const bytes = Buffer.from(parts.map((p) => parseInt(p, 16)))
	return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => bytes)])
}

async function sendMagicPacket(mac: string): Promise<void> {
	const packet = magicPacket(mac)
	const socket = dgram.createSocket('udp4')
	try {
		await new Promise<void>((resolve, reject) => {
			socket.once('error', reject)
			socket.bind(() => {
				socket.setBroadcast(true)
				socket.send(packet, 9, '255.255.255.255', (err) => (err ? reject(err) : resolve()))
			})
		})
	} finally {
		socket.close()
	}
}

export function UpdateActions(self: ModuleInstance): void {
	const state = self.deviceState
	const screens = screenChoices(state)
	const auxes = auxChoices(state)
	const mvws = multiviewerChoices(state)

	const targetField = (): CompanionInputFieldDropdown<'target'> => ({
		id: 'target',
		type: 'dropdown',
		label: 'Target',
		choices: TARGET_CHOICES,
		default: 'preview',
	})

	const audioDeviceFields = (): [CompanionInputFieldDropdown<'group'>, CompanionInputFieldNumber<'deviceId'>] => [
		{
			id: 'group',
			type: 'dropdown',
			label: 'Audio group',
			choices: AUDIO_GROUP_CHOICES,
			default: 'input',
			disableAutoExpression: true,
		},
		num('deviceId', 'Input / output / multiviewer number', 1, LIMITS.inputs, 1, {
			isVisibleExpression:
				"$(options:group) == 'input' || $(options:group) == 'output' || $(options:group) == 'multiviewer'",
			tooltip: 'Not used for the Dante groups',
		}),
	]

	/** Path of a layer's keying property on the preset slot (A/B) that currently is program or preview. */
	const keyingPath = async (
		options: { screen: number; layer: number; target: string },
		property: 'source' | 'enable',
	): Promise<string> => {
		const screen = int(options.screen, 'Screen', 1, LIMITS.screens)
		const layer = int(options.layer, 'Layer', 1, LIMITS.layers)
		const side = target(options.target)
		const transition = (await self.awjGetValue(transitionResource('S', screen).path)) as Transition | undefined
		const slot = slotFor(transition === 'AT_DOWN' || transition === 'AT_UP' ? transition : undefined, side)
		if (!slot) throw new Error(`Could not read the T-bar position of screen ${screen}`)
		return layerPresetPath('S', screen, slot, layer, `keying/@props/${property}`)
	}

	const definitions: CompanionActionDefinitions<ActionsSchema> = {
		take: {
			name: 'Take (screens / auxiliary screens)',
			description: 'Transitions Preview to Program. Several screens are taken at the same time.',
			options: [
				{
					id: 'screens',
					type: 'multidropdown',
					label: 'Screens',
					choices: screens,
					default: [first(screens)],
				},
				{ id: 'auxScreens', type: 'multidropdown', label: 'Auxiliary screens', choices: auxes, default: [] },
			],
			callback: async ({ options }) =>
				run(self, 'Take', async () => {
					const screenIds = (options.screens ?? []).map((s) => int(s, 'Screen', 1, LIMITS.screens))
					const auxiliaryScreenIds = (options.auxScreens ?? []).map((a) =>
						int(a, 'Auxiliary screen', 1, LIMITS.auxScreens),
					)
					if (screenIds.length === 0 && auxiliaryScreenIds.length === 0) {
						throw new Error('Select at least one screen or auxiliary screen')
					}
					await self.client.post('/take', { screenIds, auxiliaryScreenIds })
				}),
		},

		load_screen_memory: {
			name: 'Recall screen memory',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('memory', 'Memory', 1, LIMITS.screenMemories, 1),
				targetField(),
			],
			callback: async ({ options }) =>
				run(self, 'Recall screen memory', async () =>
					self.client.post(`/screens/${int(options.screen, 'Screen', 1, LIMITS.screens)}/load-memory`, {
						memoryId: int(options.memory, 'Memory', 1, LIMITS.screenMemories),
						target: target(options.target),
					}),
				),
		},

		load_aux_memory: {
			name: 'Recall auxiliary screen memory',
			options: [
				{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
				num('memory', 'Memory', 1, LIMITS.screenMemories, 1),
				targetField(),
			],
			callback: async ({ options }) =>
				run(self, 'Recall auxiliary screen memory', async () =>
					self.client.post(
						`/auxiliary-screens/${int(options.aux, 'Auxiliary screen', 1, LIMITS.auxScreens)}/load-memory`,
						{
							memoryId: int(options.memory, 'Memory', 1, LIMITS.screenMemories),
							target: target(options.target),
						},
					),
				),
		},

		load_master_memory: {
			name: 'Recall master memory',
			options: [num('memory', 'Master memory', 1, LIMITS.masterMemories, 1), targetField()],
			callback: async ({ options }) =>
				run(self, 'Recall master memory', async () =>
					self.client.post('/load-master-memory', {
						memoryId: int(options.memory, 'Master memory', 1, LIMITS.masterMemories),
						target: target(options.target),
					}),
				),
		},

		set_layer_source: {
			name: 'Set screen layer source',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('layer', 'Layer', 1, LIMITS.layers, 1),
				targetField(),
				...sourceFields(state, ['input', 'image', 'screen', 'color', 'none']),
			],
			callback: async ({ options }) =>
				run(self, 'Set layer source', async () => {
					const screen = int(options.screen, 'Screen', 1, LIMITS.screens)
					const layer = int(options.layer, 'Layer', 1, LIMITS.layers)
					return self.client.post(
						`/screens/${screen}/layers/${layer}/presets/${target(options.target)}/source`,
						resolveSource(options),
					)
				}),
		},

		set_background_source: {
			name: 'Set screen background set',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				targetField(),
				num('backgroundSet', 'Background set (0 = none)', 0, LIMITS.backgroundSets, 1),
			],
			callback: async ({ options }) =>
				run(self, 'Set background source', async () => {
					const set = int(options.backgroundSet, 'Background set', 0, LIMITS.backgroundSets)
					return self.client.post(
						`/screens/${int(options.screen, 'Screen', 1, LIMITS.screens)}/background-layer/presets/${target(options.target)}/source`,
						set === 0 ? { sourceType: 'none' } : { sourceType: 'background-set', sourceId: set },
					)
				}),
		},

		set_aux_layer_source: {
			name: 'Set auxiliary screen layer source',
			options: [
				{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
				num('layer', 'Layer', 1, LIMITS.auxLayers, 1),
				targetField(),
				...sourceFields(state, ['input', 'image', 'screen', 'none']),
			],
			callback: async ({ options }) =>
				run(self, 'Set auxiliary layer source', async () => {
					const aux = int(options.aux, 'Auxiliary screen', 1, LIMITS.auxScreens)
					const layer = int(options.layer, 'Layer', 1, LIMITS.auxLayers)
					return self.client.post(
						`/auxiliary-screens/${aux}/layers/${layer}/presets/${target(options.target)}/source`,
						resolveSource(options),
					)
				}),
		},

		multiviewer_load_memory: {
			name: 'Recall multiviewer memory',
			options: [
				{ id: 'multiviewer', type: 'dropdown', label: 'Multiviewer', choices: mvws, default: first(mvws) },
				num('memory', 'Memory', 1, LIMITS.multiviewerMemories, 1),
			],
			callback: async ({ options }) =>
				run(self, 'Recall multiviewer memory', async () =>
					self.client.post(
						`/multiviewers/${int(options.multiviewer, 'Multiviewer', 1, LIMITS.multiviewers)}/load-memory`,
						{
							memoryId: int(options.memory, 'Memory', 1, LIMITS.multiviewerMemories),
						},
					),
				),
		},

		multiviewer_widget_source: {
			name: 'Set multiviewer widget source',
			options: [
				{ id: 'multiviewer', type: 'dropdown', label: 'Multiviewer', choices: mvws, default: first(mvws) },
				num('widget', 'Widget', 1, LIMITS.widgets, 1),
				...sourceFields(state, [
					'input',
					'image',
					'screen-program',
					'screen-preview',
					'auxiliary-screen',
					'timer',
					'none',
				]),
			],
			callback: async ({ options }) =>
				run(self, 'Set widget source', async () =>
					self.client.post(
						`/multiviewers/${int(options.multiviewer, 'Multiviewer', 1, LIMITS.multiviewers)}/widgets/${int(options.widget, 'Widget', 1, LIMITS.widgets)}/source`,
						resolveSource(options),
					),
				),
		},

		audio_mute: {
			name: 'Audio: mute / unmute',
			description:
				'Mutes or unmutes one audio channel, or all channels of an input / output / multiviewer / Dante group.',
			options: [
				...audioDeviceFields(),
				num('channel', 'Channel (0 = all channels)', 0, LIMITS.audioChannels, 0),
				{
					id: 'mode',
					type: 'dropdown',
					label: 'Action',
					choices: [
						{ id: 'mute', label: 'Mute' },
						{ id: 'unmute', label: 'Unmute' },
						{ id: 'toggle', label: 'Toggle' },
					],
					default: 'toggle',
				},
			],
			callback: async ({ options }) =>
				run(self, 'Audio mute', async () => {
					const group = audioGroup(options.group)
					const device = needsDevice(group) ? int(options.deviceId, 'Device number', 1, LIMITS.inputs) : 1
					const channel = int(options.channel, 'Channel', 0, LIMITS.audioChannels)
					const base = audioBase(group, device)

					let mode = options.mode
					if (mode === 'toggle') {
						// read the current state straight from the device so the toggle is always correct
						const channels = parseAudioChannels(await self.client.get(base))
						const relevant = channel === 0 ? channels : channels.filter((c) => c.id === channel)
						if (relevant.length === 0) throw new Error(`Audio channel ${channel} not found`)
						mode =
							channel === 0
								? relevant.every((c) => c.isMuted)
									? 'unmute'
									: 'mute'
								: relevant[0].isMuted
									? 'unmute'
									: 'mute'
					}
					if (mode !== 'mute' && mode !== 'unmute') throw new Error(`Unknown action "${String(mode)}"`)
					await self.client.post(channel === 0 ? `${base}/${mode}` : `${base}/${channel}/${mode}`)
				}),
		},

		audio_set_source: {
			name: 'Audio: set channel source',
			description: 'Sets the source of an output, multiviewer or Dante Tx audio channel.',
			options: [
				{
					id: 'group',
					type: 'dropdown',
					label: 'Audio group',
					choices: AUDIO_GROUP_CHOICES.filter((c) => AUDIO_SOURCE_GROUPS.includes(c.id as AudioGroup)),
					default: 'output',
					disableAutoExpression: true,
				},
				num('deviceId', 'Output / multiviewer number', 1, LIMITS.inputs, 1, {
					isVisibleExpression: "$(options:group) == 'output' || $(options:group) == 'multiviewer'",
				}),
				num('channel', 'Channel', 1, LIMITS.audioChannels, 1),
				{
					id: 'audioSourceType',
					type: 'dropdown',
					label: 'Source type',
					choices: [
						{ id: 'none', label: 'None' },
						{ id: 'input', label: 'Input' },
						{ id: 'dante', label: 'Dante' },
					],
					default: 'input',
					disableAutoExpression: true,
				},
				num('audioSourceId', 'Source input number', 1, LIMITS.inputs, 1, {
					isVisibleExpression: "$(options:audioSourceType) == 'input'",
				}),
				num('audioSourceChannel', 'Source channel', 1, LIMITS.audioChannels, 1, {
					isVisibleExpression: "$(options:audioSourceType) != 'none'",
				}),
			],
			callback: async ({ options }) =>
				run(self, 'Audio set source', async () => {
					const group = audioGroup(options.group)
					if (!AUDIO_SOURCE_GROUPS.includes(group)) throw new Error(`The source of group "${group}" cannot be changed`)
					const device = needsDevice(group) ? int(options.deviceId, 'Device number', 1, LIMITS.inputs) : 1
					const channel = int(options.channel, 'Channel', 1, LIMITS.audioChannels)
					const type = options.audioSourceType
					let body: Record<string, unknown>
					if (type === 'none') body = { sourceType: 'none' }
					else if (type === 'dante')
						body = {
							sourceType: 'dante',
							channelId: int(options.audioSourceChannel, 'Source channel', 1, LIMITS.audioChannels),
						}
					else if (type === 'input')
						body = {
							sourceType: 'input',
							sourceId: int(options.audioSourceId, 'Source input', 1, LIMITS.inputs),
							channelId: int(options.audioSourceChannel, 'Source channel', 1, LIMITS.audioChannels),
						}
					else throw new Error(`Unknown source type "${String(type)}"`)
					return self.client.post(`${audioBase(group, device)}/${channel}/source`, body)
				}),
		},

		system_reboot: {
			name: 'System: reboot device',
			description: 'Reboots the Aquilon. Use with care – the outputs go dark.',
			options: [],
			callback: async () => run(self, 'Reboot', async () => self.client.post('/system/reboot')),
		},

		system_shutdown: {
			name: 'System: shut down device',
			description: 'Shuts the Aquilon down. Use with care – the outputs go dark.',
			options: [
				{
					id: 'wakeOnLan',
					type: 'checkbox',
					label: 'Enable Wake-on-LAN',
					default: true,
					tooltip: 'Keeps the network adapter alive so the device can be woken up with the "Wake-on-LAN" action',
				},
			],
			callback: async ({ options }) =>
				run(self, 'Shutdown', async () =>
					self.client.post('/system/shutdown', { enableWakeOnLAN: options.wakeOnLan === true }),
				),
		},

		wake_on_lan: {
			name: 'System: wake device (Wake-on-LAN)',
			description: 'Sends a magic packet. Works only after "shut down" with Wake-on-LAN enabled.',
			options: [
				{
					id: 'mac',
					type: 'textinput',
					label: 'MAC address (empty = use module configuration)',
					default: '',
					useVariables: true,
				},
			],
			callback: async ({ options }) =>
				run(self, 'Wake-on-LAN', async () => {
					const mac = (options.mac ?? '').trim() || self.config.macAddress.trim()
					if (!mac) throw new Error('No MAC address configured')
					await sendMagicPacket(mac)
					self.log('info', `Wake-on-LAN packet sent to ${mac}`)
				}),
		},

		custom_request: {
			name: 'Custom REST request',
			description: 'Sends any request below /api/tpp/v1, for functions that have no dedicated action.',
			options: [
				{
					id: 'method',
					type: 'dropdown',
					label: 'Method',
					choices: [
						{ id: 'POST', label: 'POST' },
						{ id: 'GET', label: 'GET' },
					],
					default: 'POST',
				},
				{
					id: 'path',
					type: 'textinput',
					label: 'Path (after /api/tpp/v1)',
					default: '/screens/1/take',
					useVariables: true,
				},
				{
					id: 'body',
					type: 'textinput',
					label: 'JSON body (POST only, optional)',
					default: '',
					useVariables: true,
				},
			],
			callback: async ({ options }) =>
				run(self, 'Custom request', async () => {
					const path = options.path.trim()
					if (!path.startsWith('/')) throw new Error('The path must start with "/"')
					let body: unknown
					if (options.method === 'POST' && options.body.trim() !== '') {
						try {
							body = JSON.parse(options.body)
						} catch {
							throw new Error('The body is not valid JSON')
						}
					}
					const result = options.method === 'GET' ? await self.client.get(path) : await self.client.post(path, body)
					self.log('debug', `${options.method} ${path} -> ${JSON.stringify(result) ?? 'no content'}`)
				}),
		},

		// ---- AWJ connection (Programmer's Guide v6.2) -----------------------------------------------

		layer_keying_source: {
			name: 'Screen layer: select keying preset (AWJ)',
			description: 'Selects keying preset "SLOT_n" of a layer. Needs the AWJ connection.',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('layer', 'Layer', 1, LIMITS.layers, 1),
				targetField(),
				num('slot', 'Keying preset', 1, 32, 1),
			],
			callback: async ({ options }) =>
				run(self, 'Select keying preset', async () => {
					const path = await keyingPath(options, 'source')
					self.awjSet(path, `SLOT_${int(options.slot, 'Keying preset', 1, 32)}`)
				}),
		},

		layer_keying_enable: {
			name: 'Screen layer: keying on / off (AWJ)',
			description: 'Activates or deactivates the keying of a layer. Needs the AWJ connection.',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('layer', 'Layer', 1, LIMITS.layers, 1),
				targetField(),
				{
					id: 'mode',
					type: 'dropdown',
					label: 'Keying',
					choices: [
						{ id: 'on', label: 'On' },
						{ id: 'off', label: 'Off' },
						{ id: 'toggle', label: 'Toggle' },
					],
					default: 'on',
				},
			],
			callback: async ({ options }) =>
				run(self, 'Keying on/off', async () => {
					const path = await keyingPath(options, 'enable')
					let enabled = options.mode === 'on'
					if (options.mode === 'toggle') enabled = (await self.awjGetValue(path)) !== true
					else if (options.mode !== 'on' && options.mode !== 'off') throw new Error(`Unknown mode "${options.mode}"`)
					self.awjSet(path, enabled)
				}),
		},

		input_backup_trigger: {
			name: 'Input backup: switch (AWJ)',
			description: 'Manually switches an input to its backup 1 / 2, or back to the normal source.',
			options: [
				{
					id: 'input',
					type: 'dropdown',
					label: 'Input',
					choices: inputChoices(state),
					default: first(inputChoices(state)),
				},
				{ id: 'slot', type: 'dropdown', label: 'Backup', choices: BACKUP_SLOTS, default: '1' },
			],
			callback: async ({ options }) =>
				run(self, 'Input backup', async () => {
					const input = int(options.input, 'Input', 1, LIMITS.inputs)
					self.awjSet(
						`DeviceObject/$input/@items/IN_${input}/backup/control/@props/xSelectSlot`,
						backupSlot(options.slot),
					)
				}),
		},

		input_backup_auto: {
			name: 'Input backup: automatic mode (AWJ)',
			description: 'Switches the automatic backup of an input on or off.',
			options: [
				{
					id: 'input',
					type: 'dropdown',
					label: 'Input',
					choices: inputChoices(state),
					default: first(inputChoices(state)),
				},
				{ id: 'enabled', type: 'checkbox', label: 'Automatic backup', default: true },
			],
			callback: async ({ options }) =>
				run(self, 'Input backup mode', async () => {
					const input = int(options.input, 'Input', 1, LIMITS.inputs)
					self.awjSet(
						`DeviceObject/$input/@items/IN_${input}/backup/control/@props/enableAutoSelect`,
						options.enabled === true,
					)
				}),
		},

		background_backup_trigger: {
			name: 'Background set backup: switch (AWJ)',
			description: 'Manually switches a background set to its backup 1 / 2, or back to the normal source.',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('backgroundSet', 'Background set', 1, LIMITS.backgroundSets, 1),
				{ id: 'slot', type: 'dropdown', label: 'Backup', choices: BACKUP_SLOTS, default: '1' },
			],
			callback: async ({ options }) =>
				run(self, 'Background set backup', async () => {
					const screen = int(options.screen, 'Screen', 1, LIMITS.screens)
					const set = int(options.backgroundSet, 'Background set', 1, LIMITS.backgroundSets)
					self.awjSet(
						`DeviceObject/preconfig/backgrounds/$screen/@items/S${screen}/$backgroundSet/@items/${set}/backup/control/@props/xSelectSlot`,
						backupSlot(options.slot),
					)
				}),
		},

		background_backup_auto: {
			name: 'Background set backup: automatic mode (AWJ)',
			description: 'Switches the automatic backup of a background set on or off.',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('backgroundSet', 'Background set', 1, LIMITS.backgroundSets, 1),
				{ id: 'enabled', type: 'checkbox', label: 'Automatic backup', default: true },
			],
			callback: async ({ options }) =>
				run(self, 'Background set backup mode', async () => {
					const screen = int(options.screen, 'Screen', 1, LIMITS.screens)
					const set = int(options.backgroundSet, 'Background set', 1, LIMITS.backgroundSets)
					self.awjSet(
						`DeviceObject/preconfig/backgrounds/$screen/@items/S${screen}/$backgroundSet/@items/${set}/backup/control/@props/enableAutoSelect`,
						options.enabled === true,
					)
				}),
		},

		group_backup_trigger: {
			name: 'Group backup: switch (AWJ)',
			description: 'Manually switches a backup group to its backup 1 / 2, or back to the normal sources.',
			options: [
				num('group', 'Backup group', 1, MAX_BACKUP_GROUPS, 1),
				{ id: 'slot', type: 'dropdown', label: 'Backup', choices: BACKUP_SLOTS, default: '1' },
			],
			callback: async ({ options }) =>
				run(self, 'Group backup', async () => {
					const group = int(options.group, 'Backup group', 1, MAX_BACKUP_GROUPS)
					self.awjSet(
						`DeviceObject/backup/$group/@items/GROUP_${group}/control/@props/xSelectSlot`,
						backupSlot(options.slot),
					)
				}),
		},

		group_backup_auto: {
			name: 'Group backup: automatic mode (AWJ)',
			description: 'Switches the automatic backup of a backup group on or off.',
			options: [
				num('group', 'Backup group', 1, MAX_BACKUP_GROUPS, 1),
				{ id: 'enabled', type: 'checkbox', label: 'Automatic backup', default: true },
			],
			callback: async ({ options }) =>
				run(self, 'Group backup mode', async () => {
					const group = int(options.group, 'Backup group', 1, MAX_BACKUP_GROUPS)
					self.awjSet(
						`DeviceObject/backup/$group/@items/GROUP_${group}/control/@props/enableAutoSelect`,
						options.enabled === true,
					)
				}),
		},

		timer_transport: {
			name: 'Timer: start / stop / pause (AWJ)',
			description:
				'Controls a timer. Not part of the official guides: the path comes from the object model of the Web RCS. Needs the AWJ connection.',
			options: [
				{ id: 'timer', type: 'dropdown', label: 'Timer', choices: timerChoices(state), default: 1 },
				{
					id: 'cmd',
					type: 'dropdown',
					label: 'Command',
					choices: [
						{ id: 'start', label: 'Start' },
						{ id: 'stop', label: 'Stop' },
						{ id: 'pause', label: 'Pause' },
						{ id: 'toggle_pause', label: 'Toggle start / pause' },
						{ id: 'toggle_stop', label: 'Toggle start / stop' },
					],
					default: 'start',
				},
			],
			callback: async ({ options }) =>
				run(self, 'Timer', async () => {
					const timer = int(options.timer, 'Timer', 1, LIMITS.timers)
					let command: TimerCommand
					switch (options.cmd) {
						case 'start':
							command = 'xStart'
							break
						case 'stop':
							command = 'xStop'
							break
						case 'pause':
							command = 'xPause'
							break
						case 'toggle_pause':
						case 'toggle_stop': {
							const state = await self.awjGetValue(timerStateResource(timer).path)
							const running = state === 'RUNNING' || (options.cmd === 'toggle_stop' && state === 'ELAPSED')
							command = !running ? 'xStart' : options.cmd === 'toggle_pause' ? 'xPause' : 'xStop'
							break
						}
						default:
							throw new Error(`Unknown timer command "${options.cmd}"`)
					}
					// the command is a trigger: pulse it (false, then true) so that it fires every time
					const path = timerCommandPath(timer, command)
					self.awjSet(path, false)
					self.awjSet(path, true)
				}),
		},

		awj_command: {
			name: 'Custom AWJ command',
			description:
				'Sends a read ("get") or write ("replace") command of the AWJ protocol. Reads are written to the log.',
			options: [
				{
					id: 'op',
					type: 'dropdown',
					label: 'Operation',
					choices: [
						{ id: 'replace', label: 'replace (write)' },
						{ id: 'get', label: 'get (read)' },
					],
					default: 'replace',
				},
				{
					id: 'path',
					type: 'textinput',
					label: 'Path',
					default: 'DeviceObject/$screenAuxGroup/@items/S1/control/@props/xTake',
					useVariables: true,
				},
				{ id: 'value', type: 'textinput', label: 'Value as JSON (replace only)', default: 'true', useVariables: true },
			],
			callback: async ({ options }) =>
				run(self, 'AWJ command', async () => {
					const path = options.path.trim()
					if (!path) throw new Error('No path given')
					if (options.op === 'get') {
						self.log('info', `AWJ get ${path} -> ${JSON.stringify(await self.awjGetValue(path))}`)
						return
					}
					let value: unknown
					try {
						value = JSON.parse(options.value)
					} catch {
						throw new Error('The value is not valid JSON (text needs quotes, e.g. "SLOT_2")')
					}
					self.awjSet(path, value)
				}),
		},

		refresh_device: {
			name: 'Refresh device information',
			description: 'Re-reads screen, input and image names from the device.',
			options: [],
			callback: async () => {
				await self.rescan()
			},
		},
	}

	self.setActionDefinitions(definitions)
}
