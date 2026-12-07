import type { CompanionInputFieldNumber } from '@companion-module/base'

/** Whole-number input field. Generic in the key so it fits the option types of actions and feedbacks. */
export const num = <K extends string>(
	id: K,
	label: string,
	min: number,
	max: number,
	def: number,
	extra: Partial<CompanionInputFieldNumber<K>> = {},
): CompanionInputFieldNumber<K> => ({
	id,
	type: 'number',
	label,
	min,
	max,
	default: def,
	asInteger: true,
	...extra,
})
