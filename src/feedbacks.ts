import {
	combineRgb,
	type CompanionFeedbackDefinitions,
	type CompanionFeedbackInfo,
	type CompanionInputFieldDropdown,
	type CompanionInputFieldNumber,
} from '@companion-module/base'
import {
	AUDIO_GROUP_CHOICES,
	TARGET_CHOICES,
	auxChoices,
	first,
	inputChoices,
	multiviewerChoices,
	screenChoices,
	sourceText,
	timerChoices,
} from './choices.js'
import {
	frozenOn,
	layerFreezeResource,
	loadedMemory,
	timerStateResource,
	timerTypeResource,
	timerValueResource,
	formatTimerMs,
	masterMemoryResource,
	memoryResources,
	transitionResource,
	type AwjResource,
	type ScreenKind,
	type Transition,
} from './awjresources.js'
import { num } from './fields.js'
import type ModuleInstance from './main.js'
import {
	audioResource,
	auxLayerResource,
	auxResource,
	backgroundResource,
	backgroundSetResource,
	inputResource,
	layerResource,
	multiviewerResource,
	screenResource,
	widgetEnabledResource,
	widgetResource,
	type Resource,
} from './resources.js'
import { resolveSource, sourceFields, type SourceKind, type SourceOptions } from './sources.js'
import { THUMBNAIL_CHOICES, THUMBNAIL_LIMITS, type ThumbnailKind } from './thumbnails.js'
import { inputStatusText } from './variables.js'
import {
	LIMITS,
	type AudioChannel,
	type AudioGroup,
	type BackgroundSetInfo,
	type BackgroundStatus,
	type InputInfo,
	type LayerStatus,
	type MultiviewerInfo,
	type ScreenInfo,
	type WidgetInfo,
	type SourceRef,
	type Target,
} from './types.js'

export type FeedbacksSchema = {
	awj_connected: { type: 'boolean'; options: Record<string, never> }
	screen_memory_loaded: { type: 'boolean'; options: { screen: number; target: string; memory: number } }
	aux_memory_loaded: { type: 'boolean'; options: { aux: number; target: string; memory: number } }
	master_memory_loaded: { type: 'boolean'; options: { target: string; memory: number } }
	layer_frozen: { type: 'boolean'; options: { screen: number; layer: number; target: string } }
	screen_memory_text: { type: 'value'; options: { screen: number; target: string }; result: string }
	aux_memory_text: { type: 'value'; options: { aux: number; target: string }; result: string }
	master_memory_text: { type: 'value'; options: { target: string }; result: string }
	timer_state: { type: 'boolean'; options: { timer: number; state: string } }
	timer_state_text: { type: 'value'; options: { timer: number }; result: string }
	timer_time_text: { type: 'value'; options: { timer: number }; result: string }
	thumbnail: { type: 'advanced'; options: { kind: string; number: number } }
	device_connected: { type: 'boolean'; options: Record<string, never> }
	layer_source: { type: 'boolean'; options: { screen: number; layer: number; target: string } & SourceOptions }
	layer_status: { type: 'boolean'; options: { screen: number; layer: number; target: string; status: string } }
	background_source: { type: 'boolean'; options: { screen: number; target: string; backgroundSet: number } }
	aux_layer_source: { type: 'boolean'; options: { aux: number; layer: number; target: string } & SourceOptions }
	input_valid: { type: 'boolean'; options: { input: number } }
	input_frozen: { type: 'boolean'; options: { input: number } }
	audio_muted: { type: 'boolean'; options: { group: string; deviceId: number; channel: number } }
	audio_level: { type: 'boolean'; options: { group: string; deviceId: number; channel: number } }
	device_linked: { type: 'boolean'; options: Record<string, never> }
	screen_enabled: { type: 'boolean'; options: { screen: number } }
	aux_enabled: { type: 'boolean'; options: { aux: number } }
	multiviewer_enabled: { type: 'boolean'; options: { multiviewer: number } }
	widget_enabled: { type: 'boolean'; options: { multiviewer: number; widget: number } }
	widget_source: { type: 'boolean'; options: { multiviewer: number; widget: number } & SourceOptions }
	background_set_state: { type: 'boolean'; options: { screen: number; backgroundSet: number; condition: string } }
	any_input_problem: { type: 'boolean'; options: { problem: string } }
	layer_source_text: { type: 'value'; options: { screen: number; layer: number; target: string }; result: string }
	layer_status_text: { type: 'value'; options: { screen: number; layer: number; target: string }; result: string }
	background_source_text: { type: 'value'; options: { screen: number; target: string }; result: string }
	aux_layer_source_text: { type: 'value'; options: { aux: number; layer: number; target: string }; result: string }
	widget_source_text: { type: 'value'; options: { multiviewer: number; widget: number }; result: string }
	input_status_text: { type: 'value'; options: { input: number }; result: string }
	audio_state_text: {
		type: 'value'
		options: { group: string; deviceId: number; channel: number }
		result: string
	}
}

const GREEN = { bgcolor: combineRgb(0, 140, 0), color: combineRgb(255, 255, 255) }
const RED = { bgcolor: combineRgb(200, 0, 0), color: combineRgb(255, 255, 255) }
const BLUE = { bgcolor: combineRgb(0, 90, 200), color: combineRgb(255, 255, 255) }

const LAYER_STATUS_CHOICES = [
	'off',
	'open',
	'close',
	'cross',
	'flying',
	'flying depth',
	'preempted',
	'mask',
	'out of capacity',
].map((s) => ({ id: s, label: s }))

/** Sources a multiviewer widget can show (the REST API reports aux screens as "auxiliary-screen-program") */
const WIDGET_KINDS: SourceKind[] = [
	'input',
	'image',
	'screen-program',
	'screen-preview',
	'auxiliary-screen-program',
	'timer',
	'none',
]

const TIMER_STATE_TEXT: Record<string, string> = {
	IDLE: 'Stopped',
	RUNNING: 'Running',
	PAUSED: 'Paused',
	ELAPSED: 'Elapsed',
}

const isThumbnailKind = (v: unknown): v is ThumbnailKind => THUMBNAIL_CHOICES.some((c) => c.id === v)

const isTarget = (v: unknown): v is Target => v === 'preview' || v === 'program'
const isInt = (v: unknown, min: number, max: number): v is number =>
	typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const isAudioGroup = (v: unknown): v is AudioGroup => AUDIO_GROUP_CHOICES.some((c) => c.id === v)

export function UpdateFeedbacks(self: ModuleInstance): void {
	const state = self.deviceState
	const screens = screenChoices(state)
	const auxes = auxChoices(state)
	const inputs = inputChoices(state)
	const multiviewers = multiviewerChoices(state)

	/** Registers the feedback for polling and returns the last known value */
	const watch = <T>(fb: CompanionFeedbackInfo, resource: Resource): T | undefined => {
		self.poller.watch(fb.id, resource)
		return self.poller.get<T>(resource.key)
	}
	const unsubscribe = (fb: CompanionFeedbackInfo): void => self.poller.unwatch(fb.id)

	const audioFields = (): [
		CompanionInputFieldDropdown<'group'>,
		CompanionInputFieldNumber<'deviceId'>,
		CompanionInputFieldNumber<'channel'>,
	] => [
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
		}),
		num('channel', 'Channel (0 = all channels)', 0, LIMITS.audioChannels, 0),
	]

	/** Finds the audio channels a feedback refers to, or undefined while unknown/invalid. */
	const audioChannels = (
		fb: CompanionFeedbackInfo<{ group: string; deviceId: number; channel: number }>,
	): AudioChannel[] | undefined => {
		const { group, deviceId, channel } = fb.options
		if (!isAudioGroup(group) || !isInt(channel, 0, LIMITS.audioChannels)) return undefined
		const device = group === 'rx-dante' || group === 'tx-dante' ? 1 : deviceId
		if (!isInt(device, 1, LIMITS.inputs)) return undefined
		const all = watch<AudioChannel[]>(fb, audioResource(group, device))
		if (!all) return undefined
		return channel === 0 ? all : all.filter((c) => c.id === channel)
	}

	const matchesSource = (actual: SourceRef | undefined, options: SourceOptions): boolean => {
		if (!actual) return false
		try {
			const want = resolveSource(options)
			return actual.sourceType === want.sourceType && (want.sourceId === undefined || actual.sourceId === want.sourceId)
		} catch {
			return false
		}
	}

	const widgetFields = (): [CompanionInputFieldDropdown<'multiviewer'>, CompanionInputFieldNumber<'widget'>] => [
		{ id: 'multiviewer', type: 'dropdown', label: 'Multiviewer', choices: multiviewers, default: first(multiviewers) },
		num('widget', 'Widget', 1, LIMITS.widgets, 1),
	]

	const layerFields = (): [
		CompanionInputFieldDropdown<'screen'>,
		CompanionInputFieldNumber<'layer'>,
		CompanionInputFieldDropdown<'target'>,
	] => [
		{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
		num('layer', 'Layer', 1, LIMITS.layers, 1),
		{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
	]

	/** Registers the feedback for the AWJ properties it needs and reads their current values. */
	const watchAwj = (fb: CompanionFeedbackInfo, resources: AwjResource[]): ((key: string) => unknown) => {
		self.awjStore.watchSet(fb.id, resources)
		return state.awjGet
	}
	const unsubscribeAwj = (fb: CompanionFeedbackInfo): void => self.awjStore.unwatch(fb.id)

	const memoryOf = (fb: CompanionFeedbackInfo, kind: ScreenKind, n: number, side: Target): number | undefined =>
		loadedMemory(watchAwj(fb, memoryResources(kind, n)), kind, n, side)
	const masterOf = (fb: CompanionFeedbackInfo, side: Target): number | undefined => {
		const res = masterMemoryResource(side)
		return watchAwj(fb, [res])(res.key) as number | undefined
	}
	const targetField = (): CompanionInputFieldDropdown<'target'> => ({
		id: 'target',
		type: 'dropdown',
		label: 'Target',
		choices: TARGET_CHOICES,
		default: 'program',
	})

	const definitions: CompanionFeedbackDefinitions<FeedbacksSchema> = {
		device_connected: {
			type: 'boolean',
			name: 'Device connected',
			description: 'True while the Aquilon answers the module',
			defaultStyle: GREEN,
			options: [],
			callback: () => state.connected,
		},

		layer_source: {
			type: 'boolean',
			name: 'Screen layer source',
			description: 'True when the layer of the screen uses the selected source',
			defaultStyle: GREEN,
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('layer', 'Layer', 1, LIMITS.layers, 1),
				{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
				...sourceFields(state, ['input', 'image', 'screen', 'color', 'none']),
			],
			unsubscribe,
			callback: (fb) => {
				const { screen, layer, target } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isInt(layer, 1, LIMITS.layers) || !isTarget(target)) return false
				return matchesSource(watch<LayerStatus>(fb, layerResource(screen, layer, target)), fb.options)
			},
		},

		layer_status: {
			type: 'boolean',
			name: 'Screen layer status',
			description: 'True when the layer of the screen is in the selected state (e.g. "open" = layer is displayed)',
			defaultStyle: GREEN,
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('layer', 'Layer', 1, LIMITS.layers, 1),
				{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
				{ id: 'status', type: 'dropdown', label: 'Status', choices: LAYER_STATUS_CHOICES, default: 'open' },
			],
			unsubscribe,
			callback: (fb) => {
				const { screen, layer, target, status } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isInt(layer, 1, LIMITS.layers) || !isTarget(target)) return false
				return watch<LayerStatus>(fb, layerResource(screen, layer, target))?.status === status
			},
		},

		background_source: {
			type: 'boolean',
			name: 'Screen background set',
			description: 'True when the background layer of the screen uses the selected background set',
			defaultStyle: GREEN,
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
				num('backgroundSet', 'Background set (0 = none)', 0, LIMITS.backgroundSets, 1),
			],
			unsubscribe,
			callback: (fb) => {
				const { screen, target, backgroundSet } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isTarget(target) || !isInt(backgroundSet, 0, LIMITS.backgroundSets))
					return false
				const actual = watch<BackgroundStatus>(fb, backgroundResource(screen, target))
				if (!actual) return false
				return backgroundSet === 0
					? actual.sourceType === 'none'
					: actual.sourceType === 'background-set' && actual.sourceId === backgroundSet
			},
		},

		aux_layer_source: {
			type: 'boolean',
			name: 'Auxiliary screen layer source',
			description: 'True when the layer of the auxiliary screen uses the selected source',
			defaultStyle: GREEN,
			options: [
				{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
				num('layer', 'Layer', 1, LIMITS.auxLayers, 1),
				{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
				...sourceFields(state, ['input', 'image', 'screen', 'none']),
			],
			unsubscribe,
			callback: (fb) => {
				const { aux, layer, target } = fb.options
				if (!isInt(aux, 1, LIMITS.auxScreens) || !isInt(layer, 1, LIMITS.auxLayers) || !isTarget(target)) return false
				return matchesSource(watch<SourceRef>(fb, auxLayerResource(aux, layer, target)), fb.options)
			},
		},

		input_valid: {
			type: 'boolean',
			name: 'Input signal valid',
			description: 'True when a valid signal is present on the input',
			defaultStyle: GREEN,
			options: [{ id: 'input', type: 'dropdown', label: 'Input', choices: inputs, default: first(inputs) }],
			unsubscribe,
			callback: (fb) =>
				isInt(fb.options.input, 1, LIMITS.inputs) &&
				watch<InputInfo>(fb, inputResource(fb.options.input))?.isValid === true,
		},

		input_frozen: {
			type: 'boolean',
			name: 'Input frozen',
			description: 'True when the input is frozen',
			defaultStyle: BLUE,
			options: [{ id: 'input', type: 'dropdown', label: 'Input', choices: inputs, default: first(inputs) }],
			unsubscribe,
			callback: (fb) =>
				isInt(fb.options.input, 1, LIMITS.inputs) &&
				watch<InputInfo>(fb, inputResource(fb.options.input))?.isFrozen === true,
		},

		audio_muted: {
			type: 'boolean',
			name: 'Audio muted',
			description: 'True when the channel is muted (channel 0: when all channels are muted)',
			defaultStyle: RED,
			options: audioFields(),
			unsubscribe,
			callback: (fb) => {
				const channels = audioChannels(fb)
				return channels !== undefined && channels.length > 0 && channels.every((c) => c.isMuted)
			},
		},

		audio_level: {
			type: 'boolean',
			name: 'Audio level detected',
			description: 'True when a signal level is detected (channel 0: on any channel)',
			defaultStyle: GREEN,
			options: audioFields(),
			unsubscribe,
			callback: (fb) => audioChannels(fb)?.some((c) => c.isLevelDetected) === true,
		},

		device_linked: {
			type: 'boolean',
			name: 'Device is linked',
			description: 'True while the device is part of a link (several devices acting as one)',
			defaultStyle: BLUE,
			options: [],
			callback: () => state.system?.isLinked === true,
		},

		screen_enabled: {
			type: 'boolean',
			name: 'Screen enabled',
			description: 'True when the screen is enabled on the device',
			defaultStyle: GREEN,
			options: [{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) }],
			unsubscribe,
			callback: (fb) =>
				isInt(fb.options.screen, 1, LIMITS.screens) &&
				watch<ScreenInfo>(fb, screenResource(fb.options.screen))?.isEnabled === true,
		},

		aux_enabled: {
			type: 'boolean',
			name: 'Auxiliary screen enabled',
			description: 'True when the auxiliary screen is enabled on the device',
			defaultStyle: GREEN,
			options: [{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) }],
			unsubscribe,
			callback: (fb) =>
				isInt(fb.options.aux, 1, LIMITS.auxScreens) &&
				watch<ScreenInfo>(fb, auxResource(fb.options.aux))?.isEnabled === true,
		},

		multiviewer_enabled: {
			type: 'boolean',
			name: 'Multiviewer enabled',
			description: 'True when the multiviewer is enabled on the device',
			defaultStyle: GREEN,
			options: [
				{
					id: 'multiviewer',
					type: 'dropdown',
					label: 'Multiviewer',
					choices: multiviewers,
					default: first(multiviewers),
				},
			],
			unsubscribe,
			callback: (fb) =>
				isInt(fb.options.multiviewer, 1, LIMITS.multiviewers) &&
				watch<MultiviewerInfo>(fb, multiviewerResource(fb.options.multiviewer))?.isEnabled === true,
		},

		widget_enabled: {
			type: 'boolean',
			name: 'Multiviewer widget enabled',
			description: 'True when the widget of the multiviewer is enabled',
			defaultStyle: GREEN,
			options: widgetFields(),
			unsubscribe,
			callback: (fb) => {
				const { multiviewer, widget } = fb.options
				if (!isInt(multiviewer, 1, LIMITS.multiviewers) || !isInt(widget, 1, LIMITS.widgets)) return false
				return watch<WidgetInfo>(fb, widgetEnabledResource(multiviewer, widget))?.isEnabled === true
			},
		},

		widget_source: {
			type: 'boolean',
			name: 'Multiviewer widget source',
			description: 'True when the widget of the multiviewer shows the selected source',
			defaultStyle: GREEN,
			options: [...widgetFields(), ...sourceFields(state, WIDGET_KINDS)],
			unsubscribe,
			callback: (fb) => {
				const { multiviewer, widget } = fb.options
				if (!isInt(multiviewer, 1, LIMITS.multiviewers) || !isInt(widget, 1, LIMITS.widgets)) return false
				return matchesSource(watch<SourceRef>(fb, widgetResource(multiviewer, widget)), fb.options)
			},
		},

		background_set_state: {
			type: 'boolean',
			name: 'Background set state',
			description: 'True when the background set of the screen is valid (usable) or empty',
			defaultStyle: GREEN,
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				num('backgroundSet', 'Background set', 1, LIMITS.backgroundSets, 1),
				{
					id: 'condition',
					type: 'dropdown',
					label: 'Condition',
					choices: [
						{ id: 'valid', label: 'Valid (not empty)' },
						{ id: 'empty', label: 'Empty' },
					],
					default: 'valid',
				},
			],
			unsubscribe,
			callback: (fb) => {
				const { screen, backgroundSet, condition } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isInt(backgroundSet, 1, LIMITS.backgroundSets)) return false
				const set = watch<BackgroundSetInfo>(fb, backgroundSetResource(screen, backgroundSet))
				if (!set) return false
				return condition === 'empty' ? set.isEmpty : set.isValid && !set.isEmpty
			},
		},

		any_input_problem: {
			type: 'boolean',
			name: 'Any input has a problem',
			description:
				'True when at least one enabled input has no signal and/or is frozen. Needs "Poll all inputs" in the module configuration.',
			defaultStyle: RED,
			options: [
				{
					id: 'problem',
					type: 'dropdown',
					label: 'Problem',
					choices: [
						{ id: 'no-signal', label: 'No signal' },
						{ id: 'frozen', label: 'Frozen' },
						{ id: 'either', label: 'No signal or frozen' },
					],
					default: 'no-signal',
				},
			],
			callback: (fb) => {
				const { problem } = fb.options
				if (state.liveInputs.size === 0) return false // input polling is off or has not delivered data yet
				for (const [id, discovered] of state.inputs) {
					if (!discovered.isEnabled) continue
					const input = state.input(id) ?? discovered
					if (problem !== 'frozen' && !input.isValid) return true
					if (problem !== 'no-signal' && input.isFrozen) return true
				}
				return false
			},
		},

		// ---- value feedbacks: usable in button text ($(local:...) in presets) and in expressions ----------

		layer_source_text: {
			type: 'value',
			name: 'Screen layer source (text)',
			description: 'Name of the source of the layer, e.g. "IN3 – Camera". Empty while unknown.',
			options: layerFields(),
			unsubscribe,
			callback: (fb) => {
				const { screen, layer, target } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isInt(layer, 1, LIMITS.layers) || !isTarget(target)) return ''
				return sourceText(state, watch<LayerStatus>(fb, layerResource(screen, layer, target)))
			},
		},

		layer_status_text: {
			type: 'value',
			name: 'Screen layer status (text)',
			description: 'Status of the layer: off, open, close, cross, flying, ...',
			options: layerFields(),
			unsubscribe,
			callback: (fb) => {
				const { screen, layer, target } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isInt(layer, 1, LIMITS.layers) || !isTarget(target)) return ''
				return watch<LayerStatus>(fb, layerResource(screen, layer, target))?.status ?? ''
			},
		},

		background_source_text: {
			type: 'value',
			name: 'Screen background (text)',
			description: 'Background set used by the screen, e.g. "BG2", or "None"',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
			],
			unsubscribe,
			callback: (fb) => {
				const { screen, target } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isTarget(target)) return ''
				return sourceText(state, watch<BackgroundStatus>(fb, backgroundResource(screen, target)))
			},
		},

		aux_layer_source_text: {
			type: 'value',
			name: 'Auxiliary screen layer source (text)',
			description: 'Name of the source of the auxiliary screen layer',
			options: [
				{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
				num('layer', 'Layer', 1, LIMITS.auxLayers, 1),
				{ id: 'target', type: 'dropdown', label: 'Target', choices: TARGET_CHOICES, default: 'program' },
			],
			unsubscribe,
			callback: (fb) => {
				const { aux, layer, target } = fb.options
				if (!isInt(aux, 1, LIMITS.auxScreens) || !isInt(layer, 1, LIMITS.auxLayers) || !isTarget(target)) return ''
				return sourceText(state, watch<SourceRef>(fb, auxLayerResource(aux, layer, target)))
			},
		},

		widget_source_text: {
			type: 'value',
			name: 'Multiviewer widget source (text)',
			description: 'Name of the source shown in the widget',
			options: widgetFields(),
			unsubscribe,
			callback: (fb) => {
				const { multiviewer, widget } = fb.options
				if (!isInt(multiviewer, 1, LIMITS.multiviewers) || !isInt(widget, 1, LIMITS.widgets)) return ''
				return sourceText(state, watch<SourceRef>(fb, widgetResource(multiviewer, widget)))
			},
		},

		input_status_text: {
			type: 'value',
			name: 'Input status (text)',
			description: '"OK", "No signal", "Frozen" or "Disabled"',
			options: [{ id: 'input', type: 'dropdown', label: 'Input', choices: inputs, default: first(inputs) }],
			unsubscribe,
			callback: (fb) => {
				if (!isInt(fb.options.input, 1, LIMITS.inputs)) return ''
				const input = watch<InputInfo>(fb, inputResource(fb.options.input))
				if (!input) return ''
				return input.isEnabled ? inputStatusText(input) : 'Disabled'
			},
		},

		audio_state_text: {
			type: 'value',
			name: 'Audio state (text)',
			description:
				'"Muted", "Unmuted" or "Mixed" (channel 0 with some channels muted); "+ level" while a signal is detected',
			options: audioFields(),
			unsubscribe,
			callback: (fb) => {
				const channels = audioChannels(fb)
				if (!channels || channels.length === 0) return ''
				const muted = channels.filter((c) => c.isMuted).length
				const base = muted === channels.length ? 'Muted' : muted === 0 ? 'Unmuted' : 'Mixed'
				return channels.some((c) => c.isLevelDetected) ? `${base} + level` : base
			},
		},

		// ---- additional status through the AWJ connection (Programmer's Guide v6.2) ----------------

		awj_connected: {
			type: 'boolean',
			name: 'AWJ connection established',
			description: 'True while the TCP connection for the additional status (memories, T-bar, freeze) is up',
			defaultStyle: GREEN,
			options: [],
			callback: () => state.awjConnected,
		},

		screen_memory_loaded: {
			type: 'boolean',
			name: 'Screen memory loaded',
			description: 'True when the selected memory was the last one loaded on program / preview of the screen (AWJ)',
			defaultStyle: GREEN,
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				targetField(),
				num('memory', 'Memory', 1, LIMITS.screenMemories, 1),
			],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { screen, target, memory } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isTarget(target)) return false
				return memoryOf(fb, 'S', screen, target) === memory
			},
		},

		aux_memory_loaded: {
			type: 'boolean',
			name: 'Auxiliary screen memory loaded',
			description:
				'True when the selected memory was the last one loaded on program / preview of the auxiliary screen (AWJ)',
			defaultStyle: GREEN,
			options: [
				{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
				targetField(),
				num('memory', 'Memory', 1, LIMITS.screenMemories, 1),
			],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { aux, target, memory } = fb.options
				if (!isInt(aux, 1, LIMITS.auxScreens) || !isTarget(target)) return false
				return memoryOf(fb, 'A', aux, target) === memory
			},
		},

		master_memory_loaded: {
			type: 'boolean',
			name: 'Master memory loaded',
			description: 'True when the selected master memory was the last one loaded on program / preview (AWJ)',
			defaultStyle: GREEN,
			options: [targetField(), num('memory', 'Master memory', 1, LIMITS.masterMemories, 1)],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { target, memory } = fb.options
				return isTarget(target) && masterOf(fb, target) === memory
			},
		},

		layer_frozen: {
			type: 'boolean',
			name: 'Screen layer frozen',
			description: 'True when the layer is frozen on program / preview (AWJ, firmware 4.4 or higher)',
			defaultStyle: BLUE,
			options: layerFields(),
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { screen, layer, target } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isInt(layer, 1, LIMITS.layers) || !isTarget(target)) return false
				const freeze = layerFreezeResource(screen, layer)
				const transition = transitionResource('S', screen)
				const get = watchAwj(fb, [freeze, transition])
				return frozenOn(get(freeze.key) as string[] | undefined, get(transition.key) as Transition | undefined, target)
			},
		},

		screen_memory_text: {
			type: 'value',
			name: 'Screen loaded memory (text)',
			description: 'Number of the memory last loaded on program / preview of the screen, empty while unknown (AWJ)',
			options: [
				{ id: 'screen', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
				targetField(),
			],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { screen, target } = fb.options
				if (!isInt(screen, 1, LIMITS.screens) || !isTarget(target)) return ''
				return String(memoryOf(fb, 'S', screen, target) ?? '')
			},
		},

		aux_memory_text: {
			type: 'value',
			name: 'Auxiliary screen loaded memory (text)',
			description: 'Number of the memory last loaded on program / preview of the auxiliary screen (AWJ)',
			options: [
				{ id: 'aux', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
				targetField(),
			],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { aux, target } = fb.options
				if (!isInt(aux, 1, LIMITS.auxScreens) || !isTarget(target)) return ''
				return String(memoryOf(fb, 'A', aux, target) ?? '')
			},
		},

		master_memory_text: {
			type: 'value',
			name: 'Loaded master memory (text)',
			description: 'Number of the master memory last loaded on program / preview (AWJ)',
			options: [targetField()],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => (isTarget(fb.options.target) ? String(masterOf(fb, fb.options.target) ?? '') : ''),
		},

		timer_state: {
			type: 'boolean',
			name: 'Timer state (AWJ)',
			description: 'True when the timer is stopped, running, paused or elapsed. Not part of the official guides.',
			defaultStyle: GREEN,
			options: [
				{ id: 'timer', type: 'dropdown', label: 'Timer', choices: timerChoices(state), default: 1 },
				{
					id: 'state',
					type: 'dropdown',
					label: 'State',
					choices: [
						{ id: 'RUNNING', label: 'Running' },
						{ id: 'PAUSED', label: 'Paused' },
						{ id: 'IDLE', label: 'Stopped' },
						{ id: 'ELAPSED', label: 'Elapsed' },
					],
					default: 'RUNNING',
				},
			],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				const { timer, state: wanted } = fb.options
				if (!isInt(timer, 1, LIMITS.timers)) return false
				const res = timerStateResource(timer)
				return watchAwj(fb, [res])(res.key) === wanted
			},
		},

		timer_state_text: {
			type: 'value',
			name: 'Timer state (text, AWJ)',
			description: '"Stopped", "Running", "Paused" or "Elapsed"; empty while unknown',
			options: [{ id: 'timer', type: 'dropdown', label: 'Timer', choices: timerChoices(state), default: 1 }],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				if (!isInt(fb.options.timer, 1, LIMITS.timers)) return ''
				const res = timerStateResource(fb.options.timer)
				return TIMER_STATE_TEXT[String(watchAwj(fb, [res])(res.key))] ?? ''
			},
		},

		timer_time_text: {
			type: 'value',
			name: 'Timer time (text, AWJ, experimental)',
			description:
				'Current time of the timer as mm:ss, empty while unknown. The device may not report it, see the help page.',
			options: [{ id: 'timer', type: 'dropdown', label: 'Timer', choices: timerChoices(state), default: 1 }],
			unsubscribe: unsubscribeAwj,
			callback: (fb) => {
				if (!isInt(fb.options.timer, 1, LIMITS.timers)) return ''
				const value = timerValueResource(fb.options.timer)
				const type = timerTypeResource(fb.options.timer)
				const get = watchAwj(fb, [value, type])
				return formatTimerMs(get(value.key), get(type.key))
			},
		},

		thumbnail: {
			type: 'advanced',
			name: 'Thumbnail picture',
			description:
				'Shows a live picture (snapshot) of an input, still image, output, multiviewer or timer on the button. At most one snapshot per second is loaded in total.',
			affectedProperties: ['png64'],
			options: [
				{
					id: 'kind',
					type: 'dropdown',
					label: 'Picture of',
					choices: THUMBNAIL_CHOICES,
					default: 'inputs',
					disableAutoExpression: true,
				},
				num('number', 'Number', 1, 256, 1),
			],
			unsubscribe: (fb) => self.thumbnails.unwatch(fb.id),
			callback: (fb) => {
				const { kind, number } = fb.options
				if (!isThumbnailKind(kind) || !isInt(number, 1, THUMBNAIL_LIMITS[kind])) return {}
				const png64 = self.thumbnails.watch(fb.id, kind, number)
				return png64 ? { png64, pngalignment: 'center:center' } : {}
			},
		},
	}

	self.setFeedbackDefinitions(definitions)
}
