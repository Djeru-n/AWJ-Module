import type { CompanionInputFieldDropdown, CompanionInputFieldNumber } from '@companion-module/base'
import { auxChoices, first, imageChoices, inputChoices, screenChoices } from './choices.js'
import type { DeviceState } from './state.js'
import { LIMITS } from './types.js'

/**
 * Layer / widget sources are described by a type and a number ("input" + 3).
 * The same selector is used by the actions and the feedbacks.
 */
export type SourceKind =
	| 'none'
	| 'color'
	| 'input'
	| 'image'
	| 'screen'
	| 'screen-program'
	| 'screen-preview'
	| 'auxiliary-screen'
	| 'auxiliary-screen-program'
	| 'timer'

export type SourceOptions = {
	sourceType: string
	inputId?: number
	imageId?: number
	screenSourceId?: number
	auxSourceId?: number
	timerId?: number
}

type SourceKey = keyof SourceOptions
export type SourceField = CompanionInputFieldDropdown<SourceKey> | CompanionInputFieldNumber<SourceKey>

const KIND_LABEL: Record<SourceKind, string> = {
	none: 'None',
	color: 'Color',
	input: 'Live input',
	image: 'Still image',
	screen: 'Screen (program)',
	'screen-program': 'Screen program',
	'screen-preview': 'Screen preview',
	'auxiliary-screen': 'Auxiliary screen',
	'auxiliary-screen-program': 'Auxiliary screen program',
	timer: 'Timer',
}

/** Which option field carries the number for a source kind */
const ID_FIELD: Partial<Record<SourceKind, Exclude<SourceKey, 'sourceType'>>> = {
	input: 'inputId',
	image: 'imageId',
	screen: 'screenSourceId',
	'screen-program': 'screenSourceId',
	'screen-preview': 'screenSourceId',
	'auxiliary-screen': 'auxSourceId',
	'auxiliary-screen-program': 'auxSourceId',
	timer: 'timerId',
}

const visibleFor = (kinds: SourceKind[], field: string): string | undefined => {
	const matching = kinds.filter((k) => ID_FIELD[k] === field)
	if (matching.length === 0) return undefined
	return matching.map((k) => `$(options:sourceType) == '${k}'`).join(' || ')
}

export function sourceFields(state: DeviceState, kinds: SourceKind[]): SourceField[] {
	const inputs = inputChoices(state)
	const images = imageChoices(state)
	const screens = screenChoices(state)
	const auxes = auxChoices(state)

	const fields: SourceField[] = [
		{
			id: 'sourceType',
			type: 'dropdown',
			label: 'Source type',
			choices: kinds.map((k) => ({ id: k, label: KIND_LABEL[k] })),
			default: kinds[0],
			disableAutoExpression: true,
		},
	]
	const add = (field: SourceField | undefined, kindsFilter: string): void => {
		const isVisibleExpression = visibleFor(kinds, kindsFilter)
		if (field && isVisibleExpression) fields.push({ ...field, isVisibleExpression })
	}
	add({ id: 'inputId', type: 'dropdown', label: 'Input', choices: inputs, default: first(inputs) }, 'inputId')
	add({ id: 'imageId', type: 'dropdown', label: 'Image', choices: images, default: first(images) }, 'imageId')
	add(
		{ id: 'screenSourceId', type: 'dropdown', label: 'Screen', choices: screens, default: first(screens) },
		'screenSourceId',
	)
	add(
		{ id: 'auxSourceId', type: 'dropdown', label: 'Auxiliary screen', choices: auxes, default: first(auxes) },
		'auxSourceId',
	)
	add(
		{ id: 'timerId', type: 'number', label: 'Timer', min: 1, max: LIMITS.timers, default: 1, asInteger: true },
		'timerId',
	)
	return fields
}

/** Turns the selected options into the `{ sourceType, sourceId }` pair of the REST API. */
export function resolveSource(options: SourceOptions): { sourceType: string; sourceId?: number } {
	const kind = options.sourceType as SourceKind
	const field = ID_FIELD[kind]
	if (!field) {
		if (kind === 'none' || kind === 'color') return { sourceType: kind }
		throw new Error(`Unknown source type "${options.sourceType}"`)
	}
	const sourceId = options[field]
	if (typeof sourceId !== 'number' || !Number.isFinite(sourceId)) {
		throw new Error(`Source type "${kind}" needs a number`)
	}
	return { sourceType: kind, sourceId }
}
