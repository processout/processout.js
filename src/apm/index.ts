/// <reference path="./references.ts" />

module ProcessOut {
    export type APMOptions<D extends Record<string, unknown> = APMUserData> = D & {
      theme?: DeepPartial<ThemeOptions>
    }

    interface APM {
      on<K extends keyof APMEvents>(type: K, handler: EventHandler<APMEvents, K>): void;
      off<K extends keyof APMEvents>(type: K, handler: EventHandler<APMEvents, K>): void;
      initialise(): void
      authorize(onDone: (result: APMFinalizationResult) => void, onError: (failure: APMFinalizationFailure) => void): void
      capture(onDone: (result: APMFinalizationResult) => void, onError: (failure: APMFinalizationFailure) => void): void
    }

    export class APMImpl implements APM {
      private readonly context: APMContext

      constructor(poClient: ProcessOut, logger: TelemetryClient, container: Container, options: APMOptions) {
        let containerEl = container

        if (typeof containerEl === 'string') {
          containerEl = document.querySelector(containerEl);
        }

        const { theme, ...data } = options

        if (theme) {
          ThemeImpl.instance.update(theme)
        }

        APIImpl.resetForNewInstance();

        ContextImpl.instance.initialise({
          allowCancelation: true,
          ...data,
          success: {
            enabled: true,
            requiresAction: false,
            autoDismissDuration: 3,
            manualDismissDuration: 60,
            ...(data.success || {}),
          },
          confirmation: {
            requiresAction: false,
            timeout: MIN_15 / 1000,
            allowCancelation: true,
            ...(data.confirmation || {}),
          },
          redirect: {
            enableHeadlessMode: false,
            ...(data.redirect || {}),
          },
          logger: {
            error: (options: Omit<Parameters<TelemetryClient['reportError']>[0], 'stack'>) => {
              if (DEBUG === true) {
                console.error(options.message)
                return;
              }

              logger.reportError({
                ...options,
                stack: new Error().stack
              });
            },
            warn: (options: Omit<Parameters<TelemetryClient['reportWarning']>[0], 'stack'>) => {
              if (DEBUG === true) {
                console.warn(options.message)
                return;
              }

              logger.reportWarning({
                ...options,
                stack: new Error().stack
              });
            }
          },
          events: new APMEventsImpl(),
          reload: () => {
            ContextImpl.context.page.render(APMViewLoading)
            ContextImpl.context.page.load(APIImpl.getCurrentStep)
          },
          page: new APMPageImpl(containerEl),
          poClient: poClient,
        })

        this.context = ContextImpl.context
      }

      public initialise() {
        ContextImpl.context.events.emit('initialised')
        ContextImpl.context.page.render(APMViewLoading)
        
        ContextImpl.context.page.load(APIImpl.initialise, (err) => {
          ContextImpl.context.events.emit('start')
          if (err) {
            ContextImpl.context.events.emit('failure', { failure: { code: 'processout-js.internal-error', message: err.message } })
          }
        })
      }

      public authorize(onDone: (result: APMFinalizationResult) => void, onError: (failure: APMFinalizationFailure) => void) {
        APIImpl.finalize('AUTHORIZE', onDone, onError, this.context)
      }

      public capture(onDone: (result: APMFinalizationResult) => void, onError: (failure: APMFinalizationFailure) => void) {
        APIImpl.finalize('CAPTURE', onDone, onError, this.context)
      }

      public cleanUp() {
        // The instance's own page: the global context may already belong to a newer widget
        this.context.page.cleanUp()

        // An older instance must not cancel the polling of a newer widget
        if (this.context === ContextImpl.context) {
          APIImpl.cancelPolling()
        }
      }

      public on<K extends keyof APMEvents>(key: K, handler: EventHandler<APMEvents, K>) {
        ContextImpl.context.events.on(key, handler);
      }

      public off<K extends keyof APMEvents>(key: K, handler: EventHandler<APMEvents, K>) {
        ContextImpl.context.events.off(key, handler);
      }
    }
}
