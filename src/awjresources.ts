/**
 * Properties that are only available through the AWJ protocol (Programmer's Guide v6.2) and not through the REST API:
 * the loaded memories, the T-bar position and the freeze state of layers.
 */

export interface AwjResource {
	key: string
	/** JSON path of the property, e.g. "DeviceObject/$screenAuxGroup/@items/S1/status/@props/transition" */
	path: string
	parse: (raw: unknown) => unknown
}

export type ScreenKind = 'S' | 'A'
export type Transition = 'AT_DOWN' | 'AT_UP'
export type Side = 'program' | 'preview'

const parseTransition = (raw: unknown): Transition | undefined =>
	raw === 'AT_DOWN' || raw === 'AT_UP' ? raw : undefined

const parseMemoryId = (raw: unknown): number | undefined => {
	const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw
	return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : undefined
}

const parseFreeze = (raw: unknown): string[] =>
	Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string').map((v) => v.toUpperCase()) : []

const group = (kind: ScreenKind): string => (kind === 'S' ? '$screen' : '$auxiliary')

/** T-bar position of a screen (S) or auxiliary screen (A) */
export const transitionResource = (kind: ScreenKind, n: number): AwjResource => ({
	key: `awj:transition:${kind}${n}`,
	path: `DeviceObject/$screenAuxGroup/@items/${kind}${n}/status/@props/transition`,
	parse: parseTransition,
})

/** Number of the memory (preset) last loaded into preset slot A or B of a screen */
export const presetIdResource = (kind: ScreenKind, n: number, slot: 'A' | 'B'): AwjResource => ({
	key: `awj:presetid:${kind}${n}:${slot}`,
	path: `DeviceObject/presetBank/status/presetId/${group(kind)}/@items/${kind}${n}/$preset/@items/${slot}/@props/id`,
	parse: parseMemoryId,
})

export const masterMemoryResource = (side: Side): AwjResource => ({
	key: `awj:master:${side}`,
	path: `DeviceObject/masterPresetBank/status/lastUsed/$presetMode/@items/${side.toUpperCase()}/@props/memoryId`,
	parse: parseMemoryId,
})

/** Freeze state of a layer (firmware 4.4 or higher): a list with "DOWN" and/or "UP" */
export const layerFreezeResource = (screen: number, layer: number): AwjResource => ({
	key: `awj:freeze:S${screen}:${layer}`,
	path: `DeviceObject/$screen/@items/S${screen}/$layer/@items/${layer}/control/@props/freeze`,
	parse: parseFreeze,
})

// ---- T-bar logic (guide section 3.8) --------------------------------------------------------

/** Preset slot that holds program or preview: A is program while the T-bar is down, B while it is up. */
export function slotFor(transition: Transition | undefined, side: Side): 'A' | 'B' | undefined {
	if (!transition) return undefined
	const programIsA = transition === 'AT_DOWN'
	return (side === 'program') === programIsA ? 'A' : 'B'
}

/** Whether the layer is frozen on program / preview (table in guide section 3.5) */
export function frozenOn(freeze: string[] | undefined, transition: Transition | undefined, side: Side): boolean {
	if (!freeze || !transition) return false
	// at DOWN the program is the "DOWN" parameter set; at UP it is the "UP" set. Preview is the other one.
	const programKey = transition === 'AT_DOWN' ? 'DOWN' : 'UP'
	const wanted = side === 'program' ? programKey : programKey === 'DOWN' ? 'UP' : 'DOWN'
	return freeze.includes(wanted)
}

/** Paths of the two resources needed to know which memory is loaded on program / preview of a screen */
export function memoryResources(kind: ScreenKind, n: number): AwjResource[] {
	return [transitionResource(kind, n), presetIdResource(kind, n, 'A'), presetIdResource(kind, n, 'B')]
}

type Getter = (key: string) => unknown

/** Memory loaded on program / preview of a screen or auxiliary screen, undefined while unknown */
export function loadedMemory(get: Getter, kind: ScreenKind, n: number, side: Side): number | undefined {
	const slot = slotFor(get(transitionResource(kind, n).key) as Transition | undefined, side)
	if (!slot) return undefined
	return get(presetIdResource(kind, n, slot).key) as number | undefined
}

export const SCREEN_ADDRESS = (kind: ScreenKind, n: number): string => `${kind}${n}`

/** Path of a preset slot's layer property, e.g. keying. `slot` follows the T-bar (see slotFor). */
export const layerPresetPath = (kind: ScreenKind, n: number, slot: 'A' | 'B', layer: number, tail: string): string =>
	`DeviceObject/${group(kind)}/@items/${kind}${n}/$preset/@items/${slot}/$layer/@items/${layer}/${tail}`

// ---- timers --------------------------------------------------------------------------------
// NOT in the Programmer's Guides. The path follows from the object model that the Web RCS and the community module
// "companion-module-analogway-awj" use (device/timerList/items/TIMER_n/... == DeviceObject/$timer/@items/TIMER_n/...).

export type TimerCommand = 'xStart' | 'xStop' | 'xPause'
export type TimerState = 'IDLE' | 'RUNNING' | 'PAUSED' | 'ELAPSED'

export const TIMER_STATES: TimerState[] = ['IDLE', 'RUNNING', 'PAUSED', 'ELAPSED']

export const timerCommandPath = (timer: number, command: TimerCommand): string =>
	`DeviceObject/$timer/@items/TIMER_${timer}/control/@props/${command}`

export const timerStateResource = (timer: number): AwjResource => ({
	key: `awj:timer:${timer}:state`,
	path: `DeviceObject/$timer/@items/TIMER_${timer}/status/@props/state`,
	parse: (raw) => (typeof raw === 'string' ? raw.toUpperCase() : undefined),
})

/** Name given to the timer in the Web RCS (empty if none) */
export const timerLabelResource = (timer: number): AwjResource => ({
	key: `awj:timer:${timer}:label`,
	path: `DeviceObject/$timer/@items/TIMER_${timer}/control/@props/label`,
	parse: (raw) => (typeof raw === 'string' ? raw.trim() : ''),
})

/**
 * Current time of a timer in milliseconds. EXPERIMENTAL: the community module for the older interface reads it only on
 * LivePremier (v4.3 or higher) and says other devices do not expose it, so it may stay empty on the Aquilon.
 * Whether it counts the remaining or the elapsed time depends on the timer type.
 */
export const timerValueResource = (timer: number): AwjResource => ({
	key: `awj:timer:${timer}:value`,
	path: `DeviceObject/$timer/@items/TIMER_${timer}/status/@props/value`,
	parse: (raw) => {
		const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw
		return typeof n === 'number' && Number.isFinite(n) ? n : undefined
	},
})

export type TimerType = 'COUNTDOWN' | 'STOPWATCH' | 'CURRENTTIME'

/** Type of the timer: count down, count up (stopwatch) or time of day */
export const timerTypeResource = (timer: number): AwjResource => ({
	key: `awj:timer:${timer}:type`,
	path: `DeviceObject/$timer/@items/TIMER_${timer}/control/@props/type`,
	parse: (raw) => (typeof raw === 'string' ? raw.toUpperCase() : undefined),
})

export const TIMER_TYPE_TEXT: Record<string, string> = {
	COUNTDOWN: 'Countdown',
	STOPWATCH: 'Count up',
	CURRENTTIME: 'Time',
}

/**
 * Display text of a timer value (milliseconds).
 * Countdown / count up: 65000 -> "01:05", 3725000 -> "1:02:05", -125000 -> "-02:05" (whole seconds, rounded down).
 * Time of day: milliseconds since midnight -> "13:05:09" (always with hours).
 */
export function formatTimerMs(ms: unknown, type?: unknown): string {
	if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
	const two = (n: number): string => String(n).padStart(2, '0')
	if (type === 'CURRENTTIME') {
		const day = 86_400_000
		const total = Math.floor((((ms % day) + day) % day) / 1000)
		return `${two(Math.floor(total / 3600))}:${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`
	}
	const total = Math.floor(Math.abs(ms) / 1000)
	const h = Math.floor(total / 3600)
	const m = Math.floor((total % 3600) / 60)
	return `${ms < 0 && total > 0 ? '-' : ''}${h > 0 ? `${h}:` : ''}${two(m)}:${two(total % 60)}`
}
