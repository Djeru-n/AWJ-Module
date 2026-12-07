import { type SomeCompanionConfigField } from '@companion-module/base'

export type ModuleConfig = {
	host: string
	port: number
	pollInterval: number
	rescanMinutes: number
	pollInputs: boolean
	useAwj: boolean
	awjPort: number
	thumbnailSeconds: number
	macAddress: string
}

export type ModuleSecrets = {
	password?: string
}

export function GetConfigFields(): SomeCompanionConfigField[] {
	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: 'Information',
			value: 'Controls Analog Way Aquilon (RS / C series) with firmware v4.0 or higher through its REST API.',
		},
		{
			type: 'textinput',
			id: 'host',
			label: 'IP address or hostname',
			width: 8,
			default: '',
			minLength: 1,
		},
		{
			type: 'number',
			id: 'port',
			label: 'HTTP port',
			width: 4,
			min: 1,
			max: 65535,
			default: 80,
			asInteger: true,
		},
		{
			type: 'secret-text',
			id: 'password',
			label: 'Admin password',
			width: 8,
			description: 'Only needed when access to the Web RCS is password protected. The user is always "Admin".',
		},
		{
			type: 'number',
			id: 'pollInterval',
			label: 'Feedback poll interval (ms)',
			width: 4,
			min: 250,
			max: 10000,
			default: 1000,
			asInteger: true,
			description: 'The REST API has no push notifications. Only values used by feedbacks are polled.',
		},
		{
			type: 'checkbox',
			id: 'pollInputs',
			label: 'Poll all inputs (signal status variables)',
			width: 6,
			default: true,
			description:
				'Keeps input_N_valid / input_N_frozen / input_N_status and the input counters up to date. One request per enabled input and poll interval.',
		},
		{
			type: 'checkbox',
			id: 'useAwj',
			label: 'Use the AWJ connection (TCP) for additional status',
			width: 6,
			default: true,
			description:
				'Adds what the REST API cannot tell: the loaded memories, the T-bar position and frozen layers, with push notifications. Needs TCP port 10606 to be enabled in the Web RCS security settings.',
		},
		{
			type: 'number',
			id: 'awjPort',
			label: 'AWJ TCP port',
			width: 6,
			min: 1,
			max: 65535,
			default: 10606,
			asInteger: true,
			isVisibleExpression: '$(options:useAwj)',
		},
		{
			type: 'number',
			id: 'thumbnailSeconds',
			label: 'Thumbnail refresh (seconds)',
			width: 6,
			min: 1,
			max: 60,
			default: 2,
			asInteger: true,
			description:
				'Refresh time of the picture feedbacks. The device allows at most one snapshot request per second in total, so many thumbnails refresh more slowly.',
		},
		{
			type: 'number',
			id: 'rescanMinutes',
			label: 'Rescan labels every (minutes, 0 = never)',
			width: 6,
			min: 0,
			max: 1440,
			default: 10,
			asInteger: true,
			description: 'Re-reads screen, input and image names (used for dropdowns and variables).',
		},
		{
			type: 'textinput',
			id: 'macAddress',
			label: 'MAC address (for Wake-on-LAN)',
			width: 6,
			default: '',
			description:
				'Shown in Web RCS → Device Overview → Network, or on the front panel under CONTROL → Network. Format 00:25:90:3D:11:4A',
		},
	]
}
