import type { CompanionVariableDefinitions } from '@companion-module/base'
import type ModuleInstance from './main.js'
import {
	formatTimerMs,
	loadedMemory,
	masterMemoryResource,
	timerStateResource,
	timerTypeResource,
	timerValueResource,
	TIMER_TYPE_TEXT,
	type Side,
} from './awjresources.js'
import type { DeviceState } from './state.js'
import { LIMITS } from './types.js'

export type VariablesSchema = Record<string, string | number | boolean | undefined>

interface Entry {
	id: string
	name: string
	value: string | boolean | number
}

/** Variables derived from what discovery found. Only enabled items get a variable. */
export function variableEntries(state: DeviceState): Entry[] {
	const entries: Entry[] = [
		{ id: 'connected', name: 'Device connected', value: state.connected },
		{ id: 'system_type', name: 'Device type', value: state.system?.type ?? '' },
		{ id: 'system_label', name: 'Device label', value: state.system?.label ?? '' },
		{
			id: 'system_version',
			name: 'Firmware version',
			value: state.system
				? `${state.system.version.major}.${state.system.version.minor}.${state.system.version.patch}${state.system.version.beta ? ' beta' : ''}`
				: '',
		},
		{ id: 'system_linked', name: 'Device is linked', value: state.system?.isLinked ?? false },
		{ id: 'system_link_name', name: 'Link name', value: state.system?.linkName ?? '' },
	]
	for (const [id, s] of state.screens)
		if (s.isEnabled) entries.push({ id: `screen_${id}_label`, name: `Screen ${id} label`, value: s.label })
	for (const [id, s] of state.auxScreens)
		if (s.isEnabled) entries.push({ id: `aux_${id}_label`, name: `Auxiliary screen ${id} label`, value: s.label })
	for (const [id, i] of state.inputs)
		if (i.isEnabled)
			entries.push({ id: `input_${id}_label`, name: `Input ${id} label`, value: state.input(id)?.label ?? i.label })
	for (const [id, i] of state.images)
		if (i.isEnabled) entries.push({ id: `image_${id}_label`, name: `Image ${id} label`, value: i.label })
	for (const [id, m] of state.multiviewers)
		if (m.isEnabled) entries.push({ id: `multiviewer_${id}_label`, name: `Multiviewer ${id} label`, value: m.label })
	entries.push({ id: 'latency_ms', name: 'Device response time (ms)', value: state.latencyMs ?? '' })
	if (state.pollInputs) entries.push(...inputStatusEntries(state))
	if (state.useAwj) entries.push(...awjEntries(state))
	return entries
}

const SIDES: Side[] = ['program', 'preview']

/** What only the AWJ connection knows: the memory that was loaded last on program / preview. */
function awjEntries(state: DeviceState): Entry[] {
	const entries: Entry[] = [{ id: 'awj_connected', name: 'AWJ connection established', value: state.awjConnected }]
	const get = state.awjGet
	for (const side of SIDES) {
		for (const [id, s] of state.screens)
			if (s.isEnabled)
				entries.push({
					id: `screen_${id}_${side}_memory`,
					name: `Screen ${id} memory loaded in ${side}`,
					value: loadedMemory(get, 'S', id, side) ?? '',
				})
		for (const [id, s] of state.auxScreens)
			if (s.isEnabled)
				entries.push({
					id: `aux_${id}_${side}_memory`,
					name: `Auxiliary screen ${id} memory loaded in ${side}`,
					value: loadedMemory(get, 'A', id, side) ?? '',
				})
		entries.push({
			id: `master_${side}_memory`,
			name: `Master memory loaded in ${side}`,
			value: (get(masterMemoryResource(side).key) as number | undefined) ?? '',
		})
	}
	for (let timer = 1; timer <= LIMITS.timers; timer++) {
		entries.push({ id: `timer_${timer}_label`, name: `Timer ${timer} name`, value: state.timerLabel(timer) })
		const ms = get(timerValueResource(timer).key)
		entries.push({
			id: `timer_${timer}_type`,
			name: `Timer ${timer} type (Countdown / Count up / Time)`,
			value: TIMER_TYPE_TEXT[String(get(timerTypeResource(timer).key))] ?? '',
		})
		entries.push(
			{
				id: `timer_${timer}_time`,
				name: `Timer ${timer} time (experimental)`,
				value: formatTimerMs(ms, get(timerTypeResource(timer).key)),
			},
			{
				id: `timer_${timer}_ms`,
				name: `Timer ${timer} time in milliseconds (experimental)`,
				value: typeof ms === 'number' ? ms : '',
			},
		)
		entries.push({
			id: `timer_${timer}_state`,
			name: `Timer ${timer} state (Stopped / Running / Paused / Elapsed)`,
			value: TIMER_TEXT[String(get(timerStateResource(timer).key))] ?? '',
		})
	}
	return entries
}

const TIMER_TEXT: Record<string, string> = {
	IDLE: 'Stopped',
	RUNNING: 'Running',
	PAUSED: 'Paused',
	ELAPSED: 'Elapsed',
}

export const inputStatusText = (i: { isValid: boolean; isFrozen: boolean }): string =>
	i.isFrozen ? 'Frozen' : i.isValid ? 'OK' : 'No signal'

/** Live signal status of the enabled inputs plus counters. Needs `state.pollInputs`. */
function inputStatusEntries(state: DeviceState): Entry[] {
	const entries: Entry[] = []
	let total = 0
	let valid = 0
	let invalid = 0
	let frozen = 0
	for (const [id, discovered] of state.inputs) {
		if (!discovered.isEnabled) continue
		const i = state.input(id) ?? discovered
		total++
		if (i.isValid) valid++
		else invalid++
		if (i.isFrozen) frozen++
		entries.push(
			{ id: `input_${id}_valid`, name: `Input ${id} signal valid`, value: i.isValid },
			{ id: `input_${id}_frozen`, name: `Input ${id} frozen`, value: i.isFrozen },
			{ id: `input_${id}_status`, name: `Input ${id} status (OK / No signal / Frozen)`, value: inputStatusText(i) },
		)
	}
	entries.push(
		{ id: 'inputs_total', name: 'Number of enabled inputs', value: total },
		{ id: 'inputs_valid', name: 'Inputs with valid signal', value: valid },
		{ id: 'inputs_invalid', name: 'Inputs without signal', value: invalid },
		{ id: 'inputs_frozen', name: 'Frozen inputs', value: frozen },
	)
	return entries
}

export function UpdateVariableDefinitions(self: ModuleInstance): void {
	const definitions: CompanionVariableDefinitions<VariablesSchema> = {}
	for (const e of variableEntries(self.deviceState)) definitions[e.id] = { name: e.name }
	self.setVariableDefinitions(definitions)
	UpdateVariableValues(self)
}

/** Sets the values of all variables, or only of those whose id matches `only`. */
export function UpdateVariableValues(self: ModuleInstance, only?: RegExp): void {
	const entries = variableEntries(self.deviceState).filter((e) => !only || only.test(e.id))
	self.setVariableValues(Object.fromEntries(entries.map((e) => [e.id, e.value])))
}
