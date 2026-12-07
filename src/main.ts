import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { UpdateActions, type ActionsSchema } from './actions.js'
import { ApiError, AquilonClient, normalizeHost } from './api.js'
import { AWJ_PORT, AwjClient } from './awj.js'
import {
	masterMemoryResource,
	memoryResources,
	formatTimerMs,
	timerLabelResource,
	timerStateResource,
	timerValueResource,
} from './awjresources.js'
import { LIMITS } from './types.js'
import { AwjStore } from './awjstore.js'
import { ThumbnailService } from './thumbnails.js'
import { GetConfigFields, type ModuleConfig, type ModuleSecrets } from './config.js'
import { UpdateFeedbacks, type FeedbacksSchema } from './feedbacks.js'
import { Poller } from './poller.js'
import { inputResource } from './resources.js'
import { UpdatePresets } from './presets.js'
import { DeviceState, discoverDevice } from './state.js'
import type { InputInfo, SystemInfo } from './types.js'
import { UpgradeScripts } from './upgrades.js'
import { UpdateVariableDefinitions, UpdateVariableValues, type VariablesSchema } from './variables.js'

export type ModuleSchema = {
	config: ModuleConfig
	secrets: ModuleSecrets
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

const RECONNECT_MIN_MS = 2000
const RECONNECT_MAX_MS = 60000

export default class ModuleInstance extends InstanceBase<ModuleSchema> {
	config!: ModuleConfig
	secrets: ModuleSecrets = {}
	readonly deviceState = new DeviceState()
	client: AquilonClient
	poller: Poller
	readonly awjStore: AwjStore
	readonly thumbnails: ThumbnailService

	#generation = 0
	#reconnectDelay = RECONNECT_MIN_MS
	#reconnectTimer: NodeJS.Timeout | undefined
	#rescanTimer: NodeJS.Timeout | undefined
	#destroyed = false
	#awj: AwjClient | undefined
	#awjTimer: NodeJS.Timeout | undefined
	#awjVarTimer: NodeJS.Timeout | undefined
	#rebuildTimer: NodeJS.Timeout | undefined
	readonly #timerText = new Map<string, string>()
	#awjDelay = RECONNECT_MIN_MS
	#awjWarned = false

	constructor(internal: unknown) {
		super(internal)
		this.client = new AquilonClient({ host: '', port: 80 })
		this.awjStore = new AwjStore({
			log: (level, message) => this.log(level, message),
			onChange: (key, value, owners) => {
				// the timer time may be pushed many times a second: only whole seconds are of interest
				const time = /^awj:timer:(\d+):value$/.exec(key)
				if (time) {
					const text = formatTimerMs(value, this.awjStore.get(`awj:timer:${time[1]}:type`))
					if (this.#timerText.get(time[1]) === text) return
					this.#timerText.set(time[1], text)
				}
				this.#scheduleAwjVariables()
				const label = /^awj:timer:(\d+):label$/.exec(key)
				if (label && typeof value === 'string' && this.deviceState.timerLabels.get(Number(label[1])) !== value) {
					this.deviceState.timerLabels.set(Number(label[1]), value)
					this.#scheduleRebuild()
				}
				if (owners.length > 0) this.checkFeedbacksById(...owners)
			},
			onStale: () => this.#awjLost('the device does not answer'),
		})
		this.deviceState.awjGet = (key) => this.awjStore.get(key)
		this.thumbnails = new ThumbnailService(this.client, {
			log: (level, message) => this.log(level, message),
			onUpdate: (owners) => this.checkFeedbacksById(...owners),
		})
		this.poller = new Poller(
			this.client,
			{
				log: (level, message) => this.log(level, message),
				onChange: (key, value, owners) => {
					if (key === 'system') {
						this.deviceState.system = value as SystemInfo
						UpdateVariableValues(this)
					}
					if (key.startsWith('input:')) this.#inputChanged(Number(key.slice('input:'.length)), value as InputInfo)
					if (key === 'system') this.checkFeedbacks('device_linked')
					if (owners.length > 0) this.checkFeedbacksById(...owners)
				},
				onLatency: (ms) => {
					// rounded so that jitter does not update the variable on every poll
					const rounded = Math.max(1, Math.round(ms / 10) * 10)
					if (rounded === this.deviceState.latencyMs) return
					this.deviceState.latencyMs = rounded
					this.setVariableValues({ latency_ms: rounded })
				},
				onLost: () => this.#connectionLost(),
			},
			1000,
		)
	}

	async init(config: ModuleConfig, _isFirstInit: boolean, secrets: ModuleSecrets): Promise<void> {
		this.config = config
		this.secrets = secrets ?? {}
		this.#defineAll()
		void this.#connect()
	}

	async destroy(): Promise<void> {
		this.#destroyed = true
		this.#generation++
		this.#stop()
	}

	async configUpdated(config: ModuleConfig, secrets: ModuleSecrets): Promise<void> {
		this.config = config
		this.secrets = secrets ?? {}
		this.#stop()
		this.poller.unwatchPrefix('__input:')
		this.awjStore.unwatchPrefix('__')
		this.deviceState.reset()
		this.#defineAll()
		void this.#connect()
	}

	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}

	/** Re-reads names/labels and rebuilds dropdowns, variables and presets. */
	async rescan(): Promise<void> {
		if (!this.deviceState.connected) throw new Error('The device is not connected')
		await discoverDevice(this.client, this.deviceState, (l, m) => this.log(l, m))
		this.#watchInputs()
		this.#watchAwjVariables()
		this.#defineAll()
		this.checkAllFeedbacks()
	}

	/** A polled input changed: refresh the status variables and the aggregate feedback. */
	#inputChanged(id: number, info: InputInfo): void {
		if (!Number.isInteger(id)) return
		this.deviceState.liveInputs.set(id, info)
		UpdateVariableValues(this, /^inputs?_/)
		this.checkFeedbacks('any_input_problem')
	}

	/** Watches every enabled input for the status variables (internal owners, not feedbacks). */
	#watchInputs(): void {
		this.poller.unwatchPrefix('__input:')
		this.deviceState.liveInputs.clear()
		if (!this.deviceState.pollInputs) return
		for (const [id, input] of this.deviceState.inputs) {
			if (input.isEnabled) this.poller.watch(`__input:${id}`, inputResource(id))
		}
	}

	// ---- AWJ connection (TCP) --------------------------------------------------------------------

	/** Writes a property through the AWJ connection. */
	awjSet(path: string, value: unknown): void {
		this.#requireAwj().set(path, value)
	}

	/** Reads a property through the AWJ connection. */
	async awjGetValue(path: string): Promise<unknown> {
		return this.#requireAwj().get(path)
	}

	#requireAwj(): AwjClient {
		if (!this.#awj?.connected) {
			throw new Error(
				'The AWJ connection is not established. Enable it in the module configuration and check that the TCP port is enabled in the Web RCS security settings.',
			)
		}
		return this.#awj
	}

	/** The memories of all enabled screens are watched for the variables (internal owners, not feedbacks). */
	#watchAwjVariables(): void {
		this.awjStore.unwatchPrefix('__')
		if (!this.deviceState.useAwj) return
		for (const [id, s] of this.deviceState.screens)
			if (s.isEnabled) this.awjStore.watchSet(`__mem:S${id}`, memoryResources('S', id))
		for (const [id, s] of this.deviceState.auxScreens)
			if (s.isEnabled) this.awjStore.watchSet(`__mem:A${id}`, memoryResources('A', id))
		for (let timer = 1; timer <= LIMITS.timers; timer++)
			this.awjStore.watchSet(`__timer:${timer}`, [
				timerStateResource(timer),
				timerLabelResource(timer),
				timerValueResource(timer),
			])
		this.awjStore.watchSet('__mem:master', [masterMemoryResource('program'), masterMemoryResource('preview')])
	}

	/** Several properties change at once (e.g. after loss of the connection): update the variables once. */
	#scheduleAwjVariables(): void {
		if (this.#awjVarTimer) return
		this.#awjVarTimer = setTimeout(() => {
			this.#awjVarTimer = undefined
			UpdateVariableValues(
				this,
				/^(awj_connected$|(screen|aux|master)_.*_memory$|timer_\d+_(state|label|type|time|ms)$)/,
			)
		}, 50)
	}

	/** Names read from the device changed: dropdowns and button texts are rebuilt (once, after a short pause). */
	#scheduleRebuild(): void {
		clearTimeout(this.#rebuildTimer)
		this.#rebuildTimer = setTimeout(() => {
			this.#rebuildTimer = undefined
			if (this.#destroyed) return
			this.#defineAll()
			this.checkAllFeedbacks()
		}, 500)
	}

	async #connectAwj(generation: number): Promise<void> {
		if (this.#destroyed || generation !== this.#generation || this.deviceState.useAwj !== true) return
		const host = normalizeHost(this.config.host).replace(/^\[|\]$/g, '')
		const client = new AwjClient(
			{ host, port: this.config.awjPort || AWJ_PORT },
			{
				log: (level, message) => this.log(level, message),
				onMessage: (path, value) => this.awjStore.handleMessage(path, value),
				onClose: (reason) => {
					if (this.#awj === client) this.#awjLost(reason)
				},
			},
		)
		try {
			await client.connect()
		} catch (e) {
			client.close()
			if (!this.#awjWarned) {
				this.#awjWarned = true
				this.log(
					'warn',
					`AWJ connection to ${host}:${this.config.awjPort || AWJ_PORT} failed (${e instanceof Error ? e.message : String(e)}). Memories, T-bar and freeze status are not available. Enable the TCP port in the Web RCS security settings, or switch the AWJ connection off in the module configuration.`,
				)
			}
			this.#scheduleAwjReconnect(generation)
			return
		}
		if (this.#destroyed || generation !== this.#generation) {
			client.close()
			return
		}
		this.#awj = client
		this.#awjDelay = RECONNECT_MIN_MS
		this.#awjWarned = false
		this.deviceState.awjConnected = true
		this.log('info', 'AWJ connection established')
		this.awjStore.attach(client)
		this.checkFeedbacks('awj_connected')
		this.#scheduleAwjVariables()
	}

	#awjLost(reason: string): void {
		if (this.#destroyed || !this.#awj) return
		this.log('warn', `AWJ connection lost (${reason}), reconnecting`)
		this.#stopAwj()
		this.#scheduleAwjReconnect(this.#generation)
	}

	#scheduleAwjReconnect(generation: number): void {
		clearTimeout(this.#awjTimer)
		if (this.#destroyed || !this.deviceState.connected) return
		this.#awjTimer = setTimeout(() => void this.#connectAwj(generation), this.#awjDelay)
		this.#awjDelay = Math.min(this.#awjDelay * 2, RECONNECT_MAX_MS)
	}

	#stopAwj(): void {
		clearTimeout(this.#awjTimer)
		this.#awjTimer = undefined
		const client = this.#awj
		this.#awj = undefined
		client?.close()
		this.awjStore.detach()
		if (this.deviceState.awjConnected) {
			this.deviceState.awjConnected = false
			this.checkFeedbacks('awj_connected')
		}
		this.#scheduleAwjVariables()
	}

	#defineAll(): void {
		UpdateVariableDefinitions(this)
		UpdateActions(this)
		UpdateFeedbacks(this)
		UpdatePresets(this)
	}

	#stop(): void {
		clearTimeout(this.#reconnectTimer)
		clearTimeout(this.#rescanTimer)
		clearTimeout(this.#rebuildTimer)
		this.#rebuildTimer = undefined
		this.#reconnectTimer = undefined
		this.#rescanTimer = undefined
		this.poller.stop()
		this.thumbnails.stop()
		this.#stopAwj()
		this.client.destroy()
	}

	async #connect(): Promise<void> {
		const generation = ++this.#generation
		const host = this.config.host?.trim()
		if (!host) {
			this.updateStatus(InstanceStatus.BadConfig, 'No IP address configured')
			return
		}

		this.updateStatus(InstanceStatus.Connecting)
		this.client.destroy()
		this.client = new AquilonClient(
			{ host, port: this.config.port || 80, password: this.secrets.password },
			(level, message) => this.log(level, message),
		)
		this.poller.setClient(this.client)
		this.poller.setInterval(this.config.pollInterval || 1000)
		this.poller.clearValues()
		this.thumbnails.setClient(this.client)
		this.thumbnails.setRefresh(this.config.thumbnailSeconds || 2)
		this.thumbnails.clear()
		this.deviceState.pollInputs = this.config.pollInputs !== false
		this.deviceState.useAwj = this.config.useAwj !== false

		try {
			if (this.secrets.password) await this.client.login()
			await discoverDevice(this.client, this.deviceState, (l, m) => this.log(l, m))
			if (generation !== this.#generation) return

			this.deviceState.connected = true
			this.#reconnectDelay = RECONNECT_MIN_MS
			this.#watchInputs()
			this.#watchAwjVariables()
			this.#defineAll()
			this.poller.start()
			this.thumbnails.start()
			this.checkAllFeedbacks()
			this.#scheduleRescan()
			void this.#connectAwj(generation)

			const v = this.deviceState.system?.version
			if (v && v.major < 4) {
				this.updateStatus(
					InstanceStatus.UnknownWarning,
					`Firmware ${v.major}.${v.minor}.${v.patch} is older than 4.0, this module needs v4.0 or higher`,
				)
			} else {
				this.updateStatus(InstanceStatus.Ok)
			}
		} catch (e) {
			if (generation !== this.#generation) return
			this.deviceState.connected = false
			if (e instanceof ApiError && e.status === 401) {
				this.updateStatus(InstanceStatus.AuthenticationFailure, 'Wrong or missing password')
				this.log('error', 'The device refused access (HTTP 401). Check the Admin password in the configuration.')
			} else {
				this.updateStatus(InstanceStatus.ConnectionFailure, e instanceof Error ? e.message : String(e))
				this.log('error', `Could not connect to ${host}: ${e instanceof Error ? e.message : String(e)}`)
			}
			this.#scheduleReconnect()
		}
	}

	#connectionLost(): void {
		if (this.#destroyed) return
		this.log('warn', 'The device stopped answering, trying to reconnect')
		this.deviceState.connected = false
		this.thumbnails.stop()
		this.#stopAwj()
		this.checkFeedbacks('device_connected')
		UpdateVariableValues(this)
		this.updateStatus(InstanceStatus.ConnectionFailure, 'Device is not answering')
		this.#scheduleReconnect()
	}

	#scheduleReconnect(): void {
		if (this.#destroyed) return
		clearTimeout(this.#reconnectTimer)
		this.#reconnectTimer = setTimeout(() => void this.#connect(), this.#reconnectDelay)
		this.#reconnectDelay = Math.min(this.#reconnectDelay * 2, RECONNECT_MAX_MS)
	}

	#scheduleRescan(): void {
		clearTimeout(this.#rescanTimer)
		const minutes = this.config.rescanMinutes
		if (!minutes || minutes <= 0) return
		this.#rescanTimer = setTimeout(() => {
			this.rescan()
				.catch((e: unknown) => this.log('warn', `Rescan failed: ${e instanceof Error ? e.message : String(e)}`))
				.finally(() => this.#scheduleRescan())
		}, minutes * 60_000)
	}
}
