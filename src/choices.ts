import type { DropdownChoice } from '@companion-module/base'
import type { DeviceState } from './state.js'
import { LIMITS, type ScreenInfo } from './types.js'

export type Choice = DropdownChoice<number>

const range = (max: number): number[] => Array.from({ length: max }, (_, i) => i + 1)

function fromMap(
	map: Map<number, ScreenInfo>,
	prefix: string,
	fallbackMax: number,
	filter?: (info: ScreenInfo) => boolean,
): Choice[] {
	const entries = [...map].filter(([, info]) => (filter ? filter(info) : true))
	// Before discovery has finished (or when the device is offline) offer the documented range
	if (map.size === 0) return range(fallbackMax).map((id) => ({ id, label: `${prefix}${id}` }))
	return entries.map(([id, info]) => ({
		id,
		label: `${prefix}${id}${info.label ? ` – ${info.label}` : ''}${info.isEnabled ? '' : ' (disabled)'}`,
	}))
}

export const screenChoices = (s: DeviceState): Choice[] => fromMap(s.screens, 'S', LIMITS.screens)
export const auxChoices = (s: DeviceState): Choice[] => fromMap(s.auxScreens, 'A', LIMITS.auxScreens)
export const multiviewerChoices = (s: DeviceState): Choice[] => fromMap(s.multiviewers, 'MVW', LIMITS.multiviewers)

/** Live inputs that are usable as a source. Falls back to all inputs when none is flagged as visible. */
export function inputChoices(s: DeviceState): Choice[] {
	if (s.inputs.size === 0) return range(LIMITS.inputs).map((id) => ({ id, label: `IN${id}` }))
	const visible = [...s.inputs].filter(([, i]) => i.isEnabled && i.isVisibleInSourceLists)
	const list = visible.length > 0 ? visible : [...s.inputs]
	return list.map(([id, i]) => ({ id, label: `IN${id}${i.label ? ` – ${i.label}` : ''}` }))
}

export function imageChoices(s: DeviceState): Choice[] {
	if (s.images.size === 0) return range(LIMITS.images).map((id) => ({ id, label: `IMG${id}` }))
	const visible = [...s.images].filter(([, i]) => i.isEnabled && i.isVisibleInSourceLists)
	const list = visible.length > 0 ? visible : [...s.images]
	return list.map(([id, i]) => ({ id, label: `IMG${id}${i.label ? ` – ${i.label}` : ''}` }))
}

export const TARGET_CHOICES: DropdownChoice<string>[] = [
	{ id: 'preview', label: 'Preview' },
	{ id: 'program', label: 'Program' },
]

export const AUDIO_GROUP_CHOICES: DropdownChoice<string>[] = [
	{ id: 'input', label: 'Input' },
	{ id: 'rx-dante', label: 'Dante Rx' },
	{ id: 'output', label: 'Output' },
	{ id: 'tx-dante', label: 'Dante Tx' },
	{ id: 'multiviewer', label: 'Multiviewer' },
]

export const first = <T extends { id: unknown }>(choices: T[]): T['id'] => choices[0].id

/** Readable name of a source as reported by the device, e.g. `IN3 – PC`, `IMG1 – Logo`, `S2 – Side`. */
export function sourceText(state: DeviceState, ref: { sourceType: string; sourceId?: number } | undefined): string {
	if (!ref) return ''
	const id = ref.sourceId
	const named = (prefix: string, label: string | undefined): string => `${prefix}${id}${label ? ` – ${label}` : ''}`
	switch (ref.sourceType) {
		case 'none':
			return 'None'
		case 'color':
			return 'Color'
		case 'input':
			return named('IN', state.inputs.get(id ?? -1)?.label)
		case 'image':
			return named('IMG', state.images.get(id ?? -1)?.label)
		case 'screen':
		case 'screen-program':
			return named('S', state.screens.get(id ?? -1)?.label) + (ref.sourceType === 'screen-program' ? ' PGM' : '')
		case 'screen-preview':
			return named('S', state.screens.get(id ?? -1)?.label) + ' PVW'
		case 'auxiliary-screen':
		case 'auxiliary-screen-program':
			return named('A', state.auxScreens.get(id ?? -1)?.label)
		case 'background-set':
			return `BG${id}`
		case 'timer':
			return `Timer ${id}`
		default:
			return ref.sourceType
	}
}

/** The timers, with the name from the device where there is one: "Timer 2 – Countdown" */
export const timerChoices = (s: DeviceState): Choice[] =>
	range(LIMITS.timers).map((id) => {
		const label = s.timerLabel(id)
		return { id, label: `Timer ${id}${label ? ` – ${label}` : ''}` }
	})
