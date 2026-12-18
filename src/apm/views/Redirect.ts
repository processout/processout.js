module ProcessOut {
  const { div } = elements;
  interface RedirectProps {
    config: APIRedirectBase & Partial<PaymentContext>,
    elements?: APIElements<FormFieldResult>,
    /** The step was reloaded by the redirect poll or the tab-close check: headless mode must not auto-open another tab. */
    reloadedByRedirectPoll?: boolean
  }

  export class APMViewRedirect extends APMViewImpl<RedirectProps> {
    /** After a retryable headless error (e.g. pop-up blocked), show the normal Pay / Cancel UI. */
    private headlessManualFallback = false

    /** Overlay mounted on document.body when popup is blocked in headless mode. */
    private popupBlockedOverlayEl: HTMLElement | null = null
    private popupBlockedOverlayPage: APMPageImpl | null = null

    /** Stops the payment polling that runs while the redirect tab is open. */
    private stopRedirectPolling: (() => void) | null = null

    /** Cancels the last poll that runs after the redirect tab was closed. */
    private cancelLastRedirectCheck: (() => void) | null = null

    /** Bumped when the last poll is cancelled, so an answer that still arrives is ignored. */
    private lastCheckId = 0

    /** True once the step is done (polling, last check or the redirect tab itself) and is being reloaded: clicks and late callbacks are ignored. */
    private stepCompleted = false

    /** True once the view was unmounted: clicks and late callbacks of the redirect are ignored. */
    private unmounted = false

    /** Bumped on every click, so callbacks of an older click are ignored. */
    private clickId = 0

    /** The handler of the latest click (null when the pop-up was blocked), cancelled silently on unmount. */
    private currentHandler: { cancel: (options?: { silent?: boolean }) => void } | null = null

    private redirectBaseline() {
      const redirect = this.props.config.redirect
      return {
        actionId: this.props.config.action_id,
        redirectUrl: redirect.url,
        redirectKey: getRedirectKey(redirect),
        redirectType: redirect.type,
      }
    }

    styles = css`
      .redirect-headless-loading {
        justify-content: center;
        align-items: center;
        flex-direction: column;
        gap: 8px;
        min-height: 120px;
      }
      .redirect-headless-empty {
        min-height: 0;
        margin: 0;
        padding: 0;
        overflow: hidden;
      }
    `

    protected componentDidMount(): void {
      const headless = ContextImpl.context.redirect && ContextImpl.context.redirect.enableHeadlessMode
      if (headless && !this.headlessManualFallback) {
        if (this.props.reloadedByRedirectPoll) {
          // A tab opened here without a user gesture could start a loop of tabs: let the customer open it
          this.enterPopupBlockedFallback()
          return
        }
        this.handleRedirectClick()
      }
    }

    private enterPopupBlockedFallback() {
      const redir = ContextImpl.context.redirect
      this.headlessManualFallback = true
      // popupBlockedOverlay: true (default) → mount SDK Pay button overlay on document.body,
      //                               always visible regardless of container visibility.
      // popupBlockedOverlay: false → suppress SDK overlay; merchant handles redirect-popup-blocked.
      if (!redir || redir.popupBlockedOverlay !== false) {
        this.showPopupBlockedFallbackOverlay()
      }
      // Always emit so merchants can provide their own UI if needed.
      // retry() must be called from a real user-gesture handler.
      ContextImpl.context.events.emit('redirect-popup-blocked', {
        retry: this.handleRedirectClick.bind(this),
      })
    }

    private showPopupBlockedFallbackOverlay() {
      // Full-screen backdrop with centered content card
      const overlay = document.createElement('div')
      overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483647;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;'
      document.body.appendChild(overlay)
      this.popupBlockedOverlayEl = overlay

      // Inner wrapper gives APMPageImpl a bounded container to render into
      const content = document.createElement('div')
      content.style.cssText = 'width:100%;max-width:400px;'
      overlay.appendChild(content)

      const overlayPage = new APMPageImpl(content)
      this.popupBlockedOverlayPage = overlayPage

      overlayPage.render(APMViewPopupBlockedFallback, {
        config: this.props.config,
        onRetry: () => {
          this.removePopupBlockedFallbackOverlay()
          this.handleRedirectClick()
        },
      })

      // Auto-clean up when the payment reaches a terminal state
      const remove = () => this.removePopupBlockedFallbackOverlay()
      ContextImpl.context.events.on('success', remove)
      ContextImpl.context.events.on('failure', remove)
      ContextImpl.context.events.on('payment-cancelled', remove)
    }

    private removePopupBlockedFallbackOverlay() {
      if (this.popupBlockedOverlayEl) {
        this.popupBlockedOverlayEl.remove()
        this.popupBlockedOverlayEl = null
        this.popupBlockedOverlayPage = null
      }
    }

    protected componentWillUnmount(): void {
      super.componentWillUnmount()
      this.unmounted = true
      this.endRedirectPolling()
      this.cancelLastCheck()
      if (this.currentHandler) {
        // Closes the redirect tab and removes the overlay, with no event and no telemetry
        this.currentHandler.cancel({ silent: true })
        this.currentHandler = null
      }
    }

    private cancelLastCheck() {
      this.lastCheckId++
      if (this.cancelLastRedirectCheck) {
        this.cancelLastRedirectCheck()
        this.cancelLastRedirectCheck = null
      }
    }

    private endRedirectPolling() {
      if (this.stopRedirectPolling) {
        this.stopRedirectPolling()
        this.stopRedirectPolling = null
      }
    }

    private handleRedirectFailure(err: { message: string, code: string }) {
      const redir = ContextImpl.context.redirect
      const failure = {
        message: err.message,
        code: err.code,
      }
      const headless = redir && redir.enableHeadlessMode
      if (headless) {
        if (!this.headlessManualFallback && failure.code === 'customer.popup-blocked') {
          this.enterPopupBlockedFallback()
          return
        }
        if (this.headlessManualFallback) {
          ContextImpl.context.events.emit('failure', { failure })
          return
        }
        const silentFailureView = !!(redir && redir.silentFailureView)
        ContextImpl.context.page.criticalFailure(
          {
            title: 'Could not open payment',
            code: failure.code,
            message: failure.message,
          },
          { renderErrorView: !silentFailureView },
        )
        return
      }
      ContextImpl.context.events.emit('failure', { failure })
    }

    /**
     * The redirect poll and the tab-close check need an action id or a key on the opened link. Without either the
     * backend is the legacy module/apm, where even one poll can call the gateway early (e.g. create_token on legacy
     * tokenization) and a 5xx or 429 answer would close the PSP tab: the widget then only waits for the tab, as before
     * polling existed.
     */
    private canPollStep(): boolean {
      const actionId = this.props.config.action_id
      return (typeof actionId === 'string' && actionId !== '') || getRedirectKey(this.props.config.redirect) !== undefined
    }

    handleRedirectClick() {
      if (this.unmounted) {
        return
      }
      if (this.stepCompleted) {
        // The step is being reloaded: a new redirect and polling chain would race with the reload
        return
      }
      this.endRedirectPolling()
      this.cancelLastCheck()
      this.clickId++
      const click = this.clickId
      const context = ContextImpl.context
      // The view was unmounted, a newer click started, or another widget replaced the context: do nothing
      const isStale = () => this.unmounted || click !== this.clickId || ContextImpl.context !== context
      ContextImpl.context.events.emit('redirect-initiated')
      const pm = this.props.config.payment_method
      const actionOptions = pm
        ? new ActionHandlerOptions(
            pm.gateway_name.toLowerCase(),
            pm.logo && pm.logo.light_url ? pm.logo.light_url.raster : undefined,
          )
        : new ActionHandlerOptions()
      const redir = ContextImpl.context.redirect
      if (redir && redir.actionOverlayMountParent != null) {
        actionOptions.overlayMountParent = redir.actionOverlayMountParent
      }
      const handler = ContextImpl.context.poClient.handleAction(
        this.props.config.redirect.url,
        (token?: unknown) => {
            if (isStale()) {
              return
            }
            this.endRedirectPolling()
            this.cancelLastCheck()
            if (this.stepCompleted) {
              return
            }
            this.stepCompleted = true
            ContextImpl.context.events.emit('redirect-completed')
            const isTokenizationRedirectResult =
              ContextImpl.context.flow === 'tokenization' &&
              typeof token === 'string' &&
              token.indexOf('gway_req_') === 0
            ContextImpl.context.page.load(
              APIImpl.getCurrentStepAfterRedirect(
                isTokenizationRedirectResult ? (token as string) : undefined,
                this.redirectBaseline().redirectKey,
              ),
            )
        },
        (err) => {
          if (isStale()) {
            return
          }
          this.endRedirectPolling()
          if (this.stepCompleted) {
            // The cancel comes from our own silent cancel after the polling completed the payment, or arrived late
            return
          }
          const meta = err.metadata as { reason?: string } | undefined
          if (this.canPollStep() && err.code === 'customer.canceled' && meta && meta.reason === 'tab_closed') {
            // The tab may have been closed after the payment finished elsewhere: look once before failing
            this.cancelLastCheck()
            const checkId = this.lastCheckId
            this.cancelLastRedirectCheck = APIImpl.checkRedirectOnce(
              this.redirectBaseline(),
              {
                onLeft: () => {
                  if (isStale() || checkId !== this.lastCheckId) {
                    return
                  }
                  this.cancelLastRedirectCheck = null
                  this.stepCompleted = true
                  ContextImpl.context.events.emit('redirect-completed')
                  APIImpl.markReloadAfterRedirectPoll()
                  ContextImpl.context.page.load(APIImpl.getCurrentStep)
                },
                onUnchanged: () => {
                  if (isStale() || checkId !== this.lastCheckId) {
                    return
                  }
                  this.cancelLastRedirectCheck = null
                  this.handleRedirectFailure(err)
                },
              },
            )
            return
          }
          this.handleRedirectFailure(err)
        },
        actionOptions,
      )

      this.currentHandler = handler || null

      // A blocked pop-up returns null (the error callback already ran): no polling then.
      if (handler && this.canPollStep()) {
        this.stopRedirectPolling = APIImpl.pollRedirect(
          this.redirectBaseline(),
          () => {
            if (isStale()) {
              return
            }
            this.stopRedirectPolling = null
            this.stepCompleted = true
            handler.cancel({ silent: true })
            ContextImpl.context.events.emit('redirect-completed')
            APIImpl.markReloadAfterRedirectPoll()
            ContextImpl.context.page.load(APIImpl.getCurrentStep)
          },
        )
      }
    }

    render() {
      const headless = ContextImpl.context.redirect && ContextImpl.context.redirect.enableHeadlessMode
      if (headless && !this.headlessManualFallback) {
        const showLoader =
          !ContextImpl.context.redirect || ContextImpl.context.redirect.showHeadlessLoader !== false
        if (showLoader) {
          return page({ className: 'redirect-headless-loading' }, Loader())
        }
        return page({ className: 'redirect-headless-empty', 'aria-hidden': 'true' })
      }

      const redirectLabel = redirectButtonLabel(this.props.config);
      return (
        Main({
            config: this.props.config,
            className: "redirect-page",
            hideAmount: true,
            buttons: [
              Button({ onclick: this.handleRedirectClick.bind(this) }, redirectLabel),
              (() => {
                if (ContextImpl.context.confirmation.allowCancelation) {
                  return CancelButton({ config: this.props.config });
                } else {
                  return null;
                }
              })()
            ]
          },
          div({ className: 'heading-container' },
            Header('Continue to payment'),
            SubHeader('Click the button below to complete your payment'),
          )
        )
      )
    }
  }
}