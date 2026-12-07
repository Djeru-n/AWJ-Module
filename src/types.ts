/** Shapes of the REST API responses (see Programmer's Guide). Fields are normalised in resources.ts. */

export type Target = 'program' | 'preview'

export interface SystemInfo {
	type: string
	label: string
	isLinked: boolean
	linkName: string
	version: { major: number; minor: number; patch: number; beta: boolean }
}

export interface ScreenInfo {
	isEnabled: boolean
	label: string
}

export interface MultiviewerInfo extends ScreenInfo {
	isDuplication: boolean
}

export interface InputInfo {
	isEnabled: boolean
	capacity: number
	label: string
	isValid: boolean
	isFrozen: boolean
	isVisibleInSourceLists: boolean
}

export interface ImageInfo {
	isEnabled: boolean
	capacity: number
	label: string
	isValid: boolean
	isVisibleInSourceLists: boolean
}

export interface BackgroundSetInfo {
	isEmpty: boolean
	isValid: boolean
}

export interface WidgetInfo {
	isEnabled: boolean
}

export interface LayerStatus {
	status: string
	sourceType: string
	sourceId?: number
}

export interface BackgroundStatus {
	status: string
	/** "background-set" or "none" */
	sourceType: string
	sourceId?: number
}

export interface SourceRef {
	sourceType: string
	sourceId?: number
}

export interface AudioChannel {
	id: number
	isEnabled: boolean
	isLevelDetected: boolean
	isMuted: boolean
	label?: string
	sourceType?: string
	sourceId?: number
	channelId?: number
}

export type AudioGroup = 'input' | 'rx-dante' | 'output' | 'tx-dante' | 'multiviewer'

/** Documented maxima (Programmer's Guide v6.0) */
export const LIMITS = {
	screens: 24,
	auxScreens: 96,
	inputs: 256,
	images: 192,
	multiviewers: 8,
	widgets: 64,
	layers: 128,
	auxLayers: 8,
	backgroundSets: 8,
	screenMemories: 1000,
	masterMemories: 500,
	multiviewerMemories: 50,
	audioChannels: 256,
	timers: 4,
} as const
