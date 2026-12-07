import type {
	AudioChannel,
	BackgroundSetInfo,
	AudioGroup,
	BackgroundStatus,
	ImageInfo,
	InputInfo,
	LayerStatus,
	MultiviewerInfo,
	ScreenInfo,
	SourceRef,
	SystemInfo,
	Target,
	WidgetInfo,
} from './types.js'

/** A readable REST resource that can be polled. `key` identifies it in the cache. */
export interface Resource {
	key: string
	/** path relative to /api/tpp/v1 */
	path: string
	/** turns the raw JSON response into the normalised value kept in the cache */
	parse: (raw: unknown) => unknown
}

type Raw = Record<string, unknown>

/** The guide spells some keys inconsistently (`IsEnabled` / `isEnabled`), so look up case-insensitively. */
function pick(raw: unknown, name: string): unknown {
	if (raw === null || typeof raw !== 'object') return undefined
	const wanted = name.toLowerCase()
	for (const [k, v] of Object.entries(raw as Raw)) {
		if (k.trim().toLowerCase() === wanted) return v
	}
	return undefined
}
const bool = (raw: unknown, name: string, fallback = false): boolean => {
	const v = pick(raw, name)
	return typeof v === 'boolean' ? v : fallback
}
const str = (raw: unknown, name: string, fallback = ''): string => {
	const v = pick(raw, name)
	return typeof v === 'string' ? v : fallback
}
const num = (raw: unknown, name: string, fallback = 0): number => {
	const v = pick(raw, name)
	return typeof v === 'number' ? v : fallback
}
const optNum = (raw: unknown, name: string): number | undefined => {
	const v = pick(raw, name)
	return typeof v === 'number' ? v : undefined
}

// ---- normalisers -----------------------------------------------------------------------------

export function parseSystem(raw: unknown): SystemInfo {
	const version = pick(raw, 'version')
	return {
		type: str(raw, 'type'),
		label: str(raw, 'label'),
		isLinked: bool(raw, 'isLinked'),
		linkName: str(raw, 'linkName'),
		version: {
			major: num(version, 'major'),
			minor: num(version, 'minor'),
			patch: num(version, 'patch'),
			beta: bool(version, 'beta'),
		},
	}
}

export const parseScreen = (raw: unknown): ScreenInfo => ({
	isEnabled: bool(raw, 'isEnabled'),
	label: str(raw, 'label'),
})

export const parseMultiviewer = (raw: unknown): MultiviewerInfo => ({
	...parseScreen(raw),
	isDuplication: bool(raw, 'isDuplication'),
})

export const parseInput = (raw: unknown): InputInfo => ({
	isEnabled: bool(raw, 'isEnabled'),
	capacity: num(raw, 'capacity'),
	label: str(raw, 'label'),
	isValid: bool(raw, 'isValid'),
	isFrozen: bool(raw, 'isFrozen'),
	isVisibleInSourceLists: bool(raw, 'isVisibleInSourceLists', true),
})

export const parseImage = (raw: unknown): ImageInfo => ({
	isEnabled: bool(raw, 'isEnabled'),
	capacity: num(raw, 'capacity'),
	label: str(raw, 'label'),
	isValid: bool(raw, 'isValid'),
	isVisibleInSourceLists: bool(raw, 'isVisibleInSourceLists', true),
})

export const parseBackgroundSet = (raw: unknown): BackgroundSetInfo => ({
	isEmpty: bool(raw, 'isEmpty'),
	isValid: bool(raw, 'isValid'),
})

export const parseWidget = (raw: unknown): WidgetInfo => ({
	isEnabled: bool(raw, 'isEnabled'),
})

export const parseLayerStatus = (raw: unknown): LayerStatus => ({
	status: str(raw, 'status'),
	sourceType: str(raw, 'sourceType', 'none'),
	sourceId: optNum(raw, 'sourceId'),
})

export const parseBackgroundStatus = (raw: unknown): BackgroundStatus => ({
	status: str(raw, 'status'),
	sourceType: str(raw, 'sourceType', 'none'),
	sourceId: optNum(raw, 'sourceId'),
})

export const parseSourceRef = (raw: unknown): SourceRef => ({
	sourceType: str(raw, 'sourceType', 'none'),
	sourceId: optNum(raw, 'sourceId'),
})

export function parseAudioChannels(raw: unknown): AudioChannel[] {
	if (!Array.isArray(raw)) return []
	return raw.map((c) => ({
		id: num(c, 'id'),
		isEnabled: bool(c, 'isEnabled', true),
		isLevelDetected: bool(c, 'isLevelDetected'),
		isMuted: bool(c, 'isMuted'),
		label: str(c, 'label') || undefined,
		sourceType: str(c, 'sourceType') || undefined,
		sourceId: optNum(c, 'sourceId'),
		channelId: optNum(c, 'channelId'),
	}))
}

// ---- paths -----------------------------------------------------------------------------------

export const systemResource: Resource = { key: 'system', path: '/system', parse: parseSystem }
export const screenPath = (id: number): string => `/screens/${id}`
export const auxPath = (id: number): string => `/auxiliary-screens/${id}`
export const inputPath = (id: number): string => `/inputs/${id}`
export const imagePath = (id: number): string => `/images/${id}`
export const multiviewerPath = (id: number): string => `/multiviewers/${id}`

export const inputResource = (id: number): Resource => ({ key: `input:${id}`, path: inputPath(id), parse: parseInput })

export const screenResource = (id: number): Resource => ({
	key: `screen:${id}`,
	path: screenPath(id),
	parse: parseScreen,
})
export const auxResource = (id: number): Resource => ({ key: `aux:${id}`, path: auxPath(id), parse: parseScreen })
export const multiviewerResource = (id: number): Resource => ({
	key: `multiviewer:${id}`,
	path: multiviewerPath(id),
	parse: parseMultiviewer,
})

export const widgetEnabledResource = (mvw: number, widget: number): Resource => ({
	key: `widgetinfo:${mvw}:${widget}`,
	path: `/multiviewers/${mvw}/widgets/${widget}`,
	parse: parseWidget,
})

export const backgroundSetResource = (screen: number, set: number): Resource => ({
	key: `bgset:${screen}:${set}`,
	path: `/screens/${screen}/background-sets/${set}`,
	parse: parseBackgroundSet,
})

export const layerResource = (screen: number, layer: number, target: Target): Resource => ({
	key: `layer:${screen}:${layer}:${target}`,
	path: `/screens/${screen}/layers/${layer}/presets/${target}`,
	parse: parseLayerStatus,
})

export const backgroundResource = (screen: number, target: Target): Resource => ({
	key: `background:${screen}:${target}`,
	path: `/screens/${screen}/background-layer/presets/${target}`,
	parse: parseBackgroundStatus,
})

export const auxLayerResource = (aux: number, layer: number, target: Target): Resource => ({
	key: `auxlayer:${aux}:${layer}:${target}`,
	path: `/auxiliary-screens/${aux}/layers/${layer}/presets/${target}/source`,
	parse: parseSourceRef,
})

export const widgetResource = (mvw: number, widget: number): Resource => ({
	key: `widget:${mvw}:${widget}`,
	path: `/multiviewers/${mvw}/widgets/${widget}/source`,
	parse: parseSourceRef,
})

// ---- audio -----------------------------------------------------------------------------------

/** Base path of the channel collection of an audio group. `deviceId` is ignored for the Dante groups. */
export function audioBase(group: AudioGroup, deviceId: number): string {
	switch (group) {
		case 'input':
			return `/audio/receivers/inputs/${deviceId}/channels`
		case 'rx-dante':
			return '/audio/receivers/dante/channels'
		case 'output':
			return `/audio/transmitters/outputs/${deviceId}/channels`
		case 'tx-dante':
			return '/audio/transmitters/dante/channels'
		case 'multiviewer':
			return `/audio/transmitters/multiviewers/${deviceId}/channels`
	}
}

/** Groups whose audio channel sources can be changed through the API */
export const AUDIO_SOURCE_GROUPS: AudioGroup[] = ['output', 'tx-dante', 'multiviewer']

export const audioResource = (group: AudioGroup, deviceId: number): Resource => ({
	key: `audio:${group}:${group === 'rx-dante' || group === 'tx-dante' ? 0 : deviceId}`,
	path: audioBase(group, deviceId),
	parse: parseAudioChannels,
})
