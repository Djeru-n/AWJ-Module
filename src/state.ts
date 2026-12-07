import { ApiError, type AquilonClient, type LogFn } from './api.js'
import {
	auxPath,
	imagePath,
	inputPath,
	multiviewerPath,
	parseImage,
	parseInput,
	parseMultiviewer,
	parseScreen,
	parseSystem,
	screenPath,
	systemResource,
} from './resources.js'
import {
	LIMITS,
	type ImageInfo,
	type InputInfo,
	type MultiviewerInfo,
	type ScreenInfo,
	type SystemInfo,
} from './types.js'

/** Everything we learned about the device during discovery. Live values are kept by the Poller. */
export class DeviceState {
	connected = false
	system: SystemInfo | undefined
	screens = new Map<number, ScreenInfo>()
	auxScreens = new Map<number, ScreenInfo>()
	inputs = new Map<number, InputInfo>()
	images = new Map<number, ImageInfo>()
	multiviewers = new Map<number, MultiviewerInfo>()
	/** Whether all inputs are polled for the status variables (config option) */
	pollInputs = false
	/** Latest polled input status, only filled while `pollInputs` is on */
	liveInputs = new Map<number, InputInfo>()
	/** Round trip time of the last heartbeat request */
	latencyMs: number | undefined
	/** AWJ (TCP) connection: wanted by the configuration / currently established */
	useAwj = false
	awjConnected = false
	/** Reads a value of the AWJ store (set by the module; undefined while unknown) */
	awjGet: (key: string) => unknown = () => undefined

	/** Name of a timer as set on the device (needs the AWJ connection), empty if none */
	timerLabel(timer: number): string {
		return this.timerLabels.get(timer) ?? ''
	}

	/** Last known timer names; kept while the AWJ connection is down so that buttons do not lose their text */
	timerLabels = new Map<number, string>()

	/** Latest known data of an input: the polled one if available, otherwise what discovery found. */
	input(id: number): InputInfo | undefined {
		return this.liveInputs.get(id) ?? this.inputs.get(id)
	}

	reset(): void {
		this.connected = false
		this.system = undefined
		this.screens.clear()
		this.auxScreens.clear()
		this.inputs.clear()
		this.images.clear()
		this.multiviewers.clear()
		this.liveInputs.clear()
		this.timerLabels.clear()
		this.latencyMs = undefined
		this.awjConnected = false
	}
}

const BATCH = 16

/**
 * Reads ids 1..max in batches. Stops as soon as a complete batch could not be read
 * (the device answered with errors for all of them), so that devices with fewer
 * resources than the documented maximum are not hammered with useless requests.
 * Transport errors (device unreachable) are re-thrown.
 */
export async function scanRange<T>(max: number, readOne: (id: number) => Promise<T>): Promise<Map<number, T>> {
	const found = new Map<number, T>()
	for (let first = 1; first <= max; first += BATCH) {
		const ids = Array.from({ length: Math.min(BATCH, max - first + 1) }, (_, i) => first + i)
		const results = await Promise.allSettled(ids.map(async (id) => readOne(id)))
		let okInBatch = 0
		results.forEach((r, i) => {
			if (r.status === 'fulfilled') {
				found.set(ids[i], r.value)
				okInBatch++
			} else if (!(r.reason instanceof ApiError)) {
				throw r.reason
			}
		})
		if (okInBatch === 0) break
	}
	return found
}

/** Reads system information and the lists of screens, inputs, ... from the device. */
export async function discoverDevice(client: AquilonClient, state: DeviceState, log: LogFn): Promise<void> {
	const started = Date.now()
	state.system = parseSystem(await client.get(systemResource.path))

	const read = async <T>(max: number, path: (id: number) => string, parse: (raw: unknown) => T) =>
		scanRange(max, async (id) => parse(await client.get(path(id))))

	state.screens = await read(LIMITS.screens, screenPath, parseScreen)
	state.auxScreens = await read(LIMITS.auxScreens, auxPath, parseScreen)
	state.inputs = await read(LIMITS.inputs, inputPath, parseInput)
	state.images = await read(LIMITS.images, imagePath, parseImage)
	state.multiviewers = await read(LIMITS.multiviewers, multiviewerPath, parseMultiviewer)

	log(
		'info',
		`Discovered ${state.screens.size} screens, ${state.auxScreens.size} auxiliary screens, ${state.inputs.size} inputs, ` +
			`${state.images.size} images, ${state.multiviewers.size} multiviewers in ${Date.now() - started} ms`,
	)
}
