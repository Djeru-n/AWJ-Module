import {
	combineRgb,
	type CompanionButtonStyleProps,
	type CompanionPresetDefinitions,
	type CompanionPresetSection,
} from '@companion-module/base'
import type ModuleInstance from './main.js'
import { LIMITS } from './types.js'
import type { ModuleSchema } from './main.js'

const WHITE = combineRgb(255, 255, 255)
const BLACK = combineRgb(0, 0, 0)
const DARK = combineRgb(30, 30, 30)

const style = (text: string, bgcolor = DARK): CompanionButtonStyleProps => ({
	text,
	size: 'auto',
	color: WHITE,
	bgcolor,
	show_topbar: false,
})

/** Button text is generated from the names found on the device (presets are rebuilt after each scan). */
const name = (prefix: string, label: string): string => (label ? `${prefix}\\n${label}` : prefix)

export function UpdatePresets(self: ModuleInstance): void {
	const state = self.deviceState
	const presets: CompanionPresetDefinitions<ModuleSchema> = {}
	const groups = {
		take: [] as string[],
		memories: [] as string[],
		inputs: [] as string[],
		audio: [] as string[],
		system: [] as string[],
		layerText: [] as string[],
		alarms: [] as string[],
		thumbnails: [] as string[],
		timers: [] as string[],
	}

	for (const [id, s] of state.screens) {
		if (!s.isEnabled) continue
		const takeId = `take_screen_${id}`
		presets[takeId] = {
			type: 'simple',
			name: `Take S${id}`,
			style: style(name(`TAKE\\nS${id}`, s.label), combineRgb(160, 0, 0)),
			steps: [{ down: [{ actionId: 'take', options: { screens: [id], auxScreens: [] } }], up: [] }],
			feedbacks: [],
		}
		groups.take.push(takeId)

		const prvId = `memory_screen_${id}_preview`
		presets[prvId] = {
			type: 'simple',
			name: `S${id} recall memory to preview`,
			notes: 'Change the memory number in the action.',
			style: style(name(`S${id}\\nMEM 1\\n→ PRV`, s.label), combineRgb(0, 90, 0)),
			steps: [
				{ down: [{ actionId: 'load_screen_memory', options: { screen: id, memory: 1, target: 'preview' } }], up: [] },
			],
			feedbacks: [],
		}
		const pgmId = `memory_screen_${id}_program`
		presets[pgmId] = {
			type: 'simple',
			name: `S${id} recall memory to program`,
			notes: 'Change the memory number in the action.',
			style: style(name(`S${id}\\nMEM 1\\n→ PGM`, s.label), combineRgb(130, 70, 0)),
			steps: [
				{ down: [{ actionId: 'load_screen_memory', options: { screen: id, memory: 1, target: 'program' } }], up: [] },
			],
			feedbacks: [],
		}
		groups.memories.push(prvId, pgmId)
	}

	for (const [id, s] of state.auxScreens) {
		if (!s.isEnabled) continue
		const takeId = `take_aux_${id}`
		presets[takeId] = {
			type: 'simple',
			name: `Take A${id}`,
			style: style(name(`TAKE\\nA${id}`, s.label), combineRgb(160, 0, 0)),
			steps: [{ down: [{ actionId: 'take', options: { screens: [], auxScreens: [id] } }], up: [] }],
			feedbacks: [],
		}
		groups.take.push(takeId)
	}

	const enabledScreens = [...state.screens].filter(([, s]) => s.isEnabled).map(([id]) => id)
	if (enabledScreens.length > 1) {
		presets['take_all_screens'] = {
			type: 'simple',
			name: 'Take all screens',
			style: style('TAKE\\nALL', combineRgb(160, 0, 0)),
			steps: [{ down: [{ actionId: 'take', options: { screens: enabledScreens, auxScreens: [] } }], up: [] }],
			feedbacks: [],
		}
		groups.take.unshift('take_all_screens')
	}

	presets['master_memory_preview'] = {
		type: 'simple',
		name: 'Recall master memory to preview',
		notes: 'Change the memory number in the action.',
		style: style('MASTER\\nMEM 1\\n→ PRV', combineRgb(0, 90, 0)),
		steps: [{ down: [{ actionId: 'load_master_memory', options: { memory: 1, target: 'preview' } }], up: [] }],
		feedbacks: [],
	}
	groups.memories.unshift('master_memory_preview')

	for (const [id, i] of state.inputs) {
		if (!i.isEnabled || !i.isVisibleInSourceLists) continue
		const inputId = `input_status_${id}`
		presets[inputId] = {
			type: 'simple',
			name: `Input ${id} signal`,
			notes: 'Green: valid signal, red: no signal, blue: frozen',
			style: { ...style(name(`IN${id}`, i.label)), color: WHITE },
			steps: [{ down: [], up: [] }],
			feedbacks: [
				{
					feedbackId: 'input_valid',
					options: { input: id },
					style: { bgcolor: combineRgb(0, 110, 0), color: WHITE },
				},
				{
					feedbackId: 'input_valid',
					options: { input: id },
					isInverted: true,
					style: { bgcolor: combineRgb(150, 0, 0), color: WHITE },
				},
				{
					feedbackId: 'input_frozen',
					options: { input: id },
					style: { bgcolor: combineRgb(0, 90, 200), color: WHITE },
				},
			],
		}
		groups.inputs.push(inputId)
	}

	const muteToggle = (group: string, label: string, deviceId = 1) => ({
		type: 'simple' as const,
		name: `Mute ${label}`,
		notes: 'Toggles mute for all channels. Red while all channels are muted.',
		style: style(`MUTE\\n${label}`),
		steps: [
			{ down: [{ actionId: 'audio_mute' as const, options: { group, deviceId, channel: 0, mode: 'toggle' } }], up: [] },
		],
		feedbacks: [
			{
				feedbackId: 'audio_muted' as const,
				options: { group, deviceId, channel: 0 },
				style: { bgcolor: combineRgb(200, 0, 0), color: WHITE },
			},
		],
	})
	presets['audio_mute_rx_dante'] = muteToggle('rx-dante', 'DANTE RX')
	presets['audio_mute_tx_dante'] = muteToggle('tx-dante', 'DANTE TX')
	presets['audio_mute_output_1'] = muteToggle('output', 'OUT 1', 1)
	presets['audio_mute_input_1'] = muteToggle('input', 'IN 1', 1)
	groups.audio.push('audio_mute_input_1', 'audio_mute_output_1', 'audio_mute_rx_dante', 'audio_mute_tx_dante')

	presets['system_online'] = {
		type: 'simple',
		name: 'Device online',
		style: style('AQUILON\\nOFFLINE', combineRgb(80, 0, 0)),
		steps: [{ down: [], up: [] }],
		feedbacks: [
			{ feedbackId: 'device_connected', options: {}, style: { bgcolor: combineRgb(0, 110, 0), color: WHITE } },
		],
	}
	presets['wake_on_lan'] = {
		type: 'simple',
		name: 'Wake device (Wake-on-LAN)',
		style: style('WAKE\\nON LAN', BLACK),
		steps: [{ down: [{ actionId: 'wake_on_lan', options: { mac: '' } }], up: [] }],
		feedbacks: [],
	}
	groups.system.push('system_online', 'wake_on_lan')

	// Status buttons: their text comes from value feedbacks through local variables ($(local:name)).
	const firstEnabledScreens = [...state.screens].filter(([, s]) => s.isEnabled).slice(0, 8)
	for (const [id, s] of firstEnabledScreens) {
		const presetId = `status_layer_source_${id}`
		presets[presetId] = {
			type: 'simple',
			name: `S${id} layer 1 source (program)`,
			notes: 'Shows the source of layer 1 in program. Change screen, layer and target in the local variable.',
			style: style(`${name(`S${id} L1`, s.label)}\\n$(local:source)`),
			steps: [{ down: [], up: [] }],
			feedbacks: [],
			localVariables: [
				{
					variableType: 'feedback',
					variableName: 'source',
					headline: 'Source of the layer',
					feedbackId: 'layer_source_text',
					options: { screen: id, layer: 1, target: 'program' },
				},
			],
		}
		groups.layerText.push(presetId)
	}
	if (state.inputs.size > 0) {
		presets['status_any_input_problem'] = {
			type: 'simple',
			name: 'Input alarm (no signal)',
			notes: 'Red while any enabled input has no signal. Needs "Poll all inputs" in the module configuration.',
			style: style('INPUTS\\nOK', combineRgb(0, 90, 0)),
			steps: [{ down: [], up: [] }],
			feedbacks: [
				{
					feedbackId: 'any_input_problem',
					options: { problem: 'no-signal' },
					style: { bgcolor: combineRgb(200, 0, 0), color: WHITE, text: 'INPUT\\nALARM' },
				},
			],
		}
		groups.alarms.push('status_any_input_problem')
	}
	presets['status_audio_dante_tx'] = {
		type: 'simple',
		name: 'Dante Tx audio state',
		notes: 'Shows Muted / Unmuted / Mixed for all Dante Tx channels',
		style: style('DANTE TX\\n$(local:state)'),
		steps: [{ down: [], up: [] }],
		feedbacks: [],
		localVariables: [
			{
				variableType: 'feedback',
				variableName: 'state',
				feedbackId: 'audio_state_text',
				options: { group: 'tx-dante', deviceId: 1, channel: 0 },
			},
		],
	}
	groups.alarms.push('status_audio_dante_tx')
	presets['status_device_linked'] = {
		type: 'simple',
		name: 'Device linked',
		style: style('LINK\\nOFF'),
		steps: [{ down: [], up: [] }],
		feedbacks: [
			{
				feedbackId: 'device_linked',
				options: {},
				style: { bgcolor: combineRgb(0, 90, 200), color: WHITE, text: 'LINKED' },
			},
		],
	}
	groups.alarms.push('status_device_linked')

	// AWJ: loaded memories and thumbnails
	if (state.useAwj) {
		for (const [id, s] of firstEnabledScreens) {
			const presetId = `status_screen_memory_${id}`
			presets[presetId] = {
				type: 'simple',
				name: `S${id} loaded memory`,
				notes: 'Shows the memory that was loaded last on program (AWJ connection).',
				style: style(`${name(`S${id}`, s.label)}\\nPGM M$(local:program)\\nPVW M$(local:preview)`),
				steps: [{ down: [], up: [] }],
				feedbacks: [],
				localVariables: [
					{
						variableType: 'feedback',
						variableName: 'program',
						feedbackId: 'screen_memory_text',
						options: { screen: id, target: 'program' },
					},
					{
						variableType: 'feedback',
						variableName: 'preview',
						feedbackId: 'screen_memory_text',
						options: { screen: id, target: 'preview' },
					},
				],
			}
			groups.layerText.push(presetId)
		}
		presets['status_awj_connected'] = {
			type: 'simple',
			name: 'AWJ connection',
			style: style('AWJ\\nOFFLINE', combineRgb(80, 0, 0)),
			steps: [{ down: [], up: [] }],
			feedbacks: [
				{
					feedbackId: 'awj_connected',
					options: {},
					style: { bgcolor: combineRgb(0, 110, 0), color: WHITE, text: 'AWJ\\nOK' },
				},
			],
		}
		groups.alarms.push('status_awj_connected')
	}

	// Timers (AWJ): one button each for start / pause and for stop
	if (state.useAwj) {
		for (let timer = 1; timer <= LIMITS.timers; timer++) {
			const startId = `timer_${timer}_start_pause`
			presets[startId] = {
				type: 'simple',
				name: `Timer ${timer} start / pause`,
				notes: 'Starts the timer, pauses it while it runs. Green: running, dark green: paused.',
				style: style(name(`TIMER ${timer}`, state.timerLabel(timer)) + '\\n$(local:time)'),
				localVariables: [
					{
						variableType: 'feedback',
						variableName: 'time',
						headline: 'Time of the timer (empty if the device does not report it)',
						feedbackId: 'timer_time_text',
						options: { timer },
					},
				],
				steps: [{ down: [{ actionId: 'timer_transport', options: { timer, cmd: 'toggle_pause' } }], up: [] }],
				feedbacks: [
					{
						feedbackId: 'timer_state',
						options: { timer, state: 'RUNNING' },
						style: { bgcolor: combineRgb(0, 140, 0), color: WHITE, text: `TIMER ${timer}\\n⏸` },
					},
					{
						feedbackId: 'timer_state',
						options: { timer, state: 'PAUSED' },
						style: { bgcolor: combineRgb(0, 70, 0), color: WHITE, text: `TIMER ${timer}\\n▶` },
					},
					{
						feedbackId: 'timer_state',
						options: { timer, state: 'ELAPSED' },
						style: { bgcolor: combineRgb(200, 0, 0), color: WHITE, text: `TIMER ${timer}\\nEND` },
					},
				],
			}
			const stopId = `timer_${timer}_stop`
			presets[stopId] = {
				type: 'simple',
				name: `Timer ${timer} stop`,
				style: style(name(`TIMER ${timer}`, state.timerLabel(timer)) + '\\n⏹'),
				steps: [{ down: [{ actionId: 'timer_transport', options: { timer, cmd: 'stop' } }], up: [] }],
				feedbacks: [],
			}
			groups.timers.push(startId, stopId)
		}
	}

	const thumbs: [string, string, number][] = []
	for (const [id, i] of state.inputs)
		if (i.isEnabled && i.isVisibleInSourceLists && thumbs.length < 16) thumbs.push(['inputs', 'IN', id])
	for (const [id, i] of state.images)
		if (i.isEnabled && i.isVisibleInSourceLists && thumbs.length < 24) thumbs.push(['images', 'IMG', id])
	for (const [id, m] of state.multiviewers) if (m.isEnabled) thumbs.push(['multiviewers', 'MVW', id])
	for (const timer of [1, 2, 3, 4]) thumbs.push(['timers', 'TIMER', timer])
	for (const [kind, prefix, id] of thumbs) {
		const presetId = `thumbnail_${kind}_${id}`
		presets[presetId] = {
			type: 'simple',
			name: `${prefix}${id} picture`,
			notes: 'Live picture of the source. At most one snapshot per second is loaded in total.',
			style: { ...style(`${prefix}${id}`), alignment: 'center:bottom', size: 14 },
			steps: [{ down: [], up: [] }],
			feedbacks: [{ feedbackId: 'thumbnail', options: { kind, number: id } }],
		}
		groups.thumbnails.push(presetId)
	}

	const sections: CompanionPresetSection<ModuleSchema>[] = [
		{
			id: 'screens',
			name: 'Screens',
			definitions: [
				{ id: 'take', type: 'simple', name: 'Take', presets: groups.take },
				{ id: 'memories', type: 'simple', name: 'Memories', presets: groups.memories },
			],
		},
		{
			id: 'inputs',
			name: 'Inputs',
			definitions: [{ id: 'input_status', type: 'simple', name: 'Input status', presets: groups.inputs }],
		},
		{
			id: 'status',
			name: 'Status',
			definitions: [
				{ id: 'status_layers', type: 'simple', name: 'Layer sources', presets: groups.layerText },
				{ id: 'status_alarms', type: 'simple', name: 'Alarms & state', presets: groups.alarms },
			],
		},
		{
			id: 'timers',
			name: 'Timers',
			definitions: [{ id: 'timer_buttons', type: 'simple', name: 'Timer control', presets: groups.timers }],
		},
		{
			id: 'thumbnails',
			name: 'Pictures',
			definitions: [{ id: 'thumbnail_pictures', type: 'simple', name: 'Thumbnails', presets: groups.thumbnails }],
		},
		{
			id: 'audio',
			name: 'Audio',
			definitions: [{ id: 'audio_mute', type: 'simple', name: 'Mute', presets: groups.audio }],
		},
		{
			id: 'system',
			name: 'System',
			definitions: [{ id: 'system_buttons', type: 'simple', name: 'Device', presets: groups.system }],
		},
	].filter((s) =>
		s.definitions.some((d) => d.type === 'template' || d.presets.length > 0),
	) as CompanionPresetSection<ModuleSchema>[]

	self.setPresetDefinitions(sections, presets)
}
