module ProcessOut {
  interface SuccessProps {
    config: APISuccessBase & Partial<PaymentContext>,
    elements?: APIElements<FormFieldResult>
  }

  const { div } = elements;

  export class APMViewSuccess extends APMViewImpl<SuccessProps> {
    private timeoutSet = false
    private timeoutId: number | null = null
    private emitted = false

    styles = css`
      .success-message {
        text-align: center;
        display: flex;
        flex-direction: column;
        align-items: center;
        width: 100%;
      }

      .success-page .tick-container {
        width: 112px;
        height: 112px;
        display: flex;
        justify-content: center;
        align-items: center;
        margin-bottom: 8px
      }
      .success-page .tick-background {
        width: 76px;
        height: 76px;
      }

      .success-page .tick-container:before {
        content: "";
        position: absolute;
        width: 76px;
        height: 76px;
        border-radius: 76px;
        z-index: 0;
        animation: grow 2s ease-in-out infinite;
        background-color: ${ThemeImpl.instance.get('palette.light.surface.success')};
        @media (prefers-color-scheme: dark) {
          background-color: ${ThemeImpl.instance.get('palette.dark.surface.success')};
        }
      }
      
      .header-container {
        display: flex;
        flex-direction: column;
        gap: 4px
      }
    `

    private timeout;
    // The context this view was created for, so a later widget can't be mistaken for it
    private context: APMContext

    constructor(container: Element, shadow: ShadowRoot | Document, props: SuccessProps) {
      super(container, shadow, props);

      this.context = ContextImpl.context

      if (this.context.success.requiresAction) {
        this.timeout = this.context.success.manualDismissDuration;
      } else {
        this.timeout = this.context.success.autoDismissDuration;
      }
    }

    private payload(trigger: 'user' | 'timeout') {
      const config = this.props.config;
      const token = config.customer_token;
      const payload: APMEvents['success'] = {
        trigger,
        paymentState: config.state as APMEvents['success']['paymentState'],
      };

      if (config.available_actions && config.available_actions.length > 0) {
        payload.availableActions = config.available_actions;
      }

      if (token && token.id) {
        payload.customerTokenId = token.id;
      }

      return payload;
    }

    // Emits `success` at most once per view, whichever of the Done click or the timeout comes first
    private emitSuccess(trigger: 'user' | 'timeout') {
      if (this.emitted) {
        return
      }

      // A new widget replaced the context, so this view is stale
      if (ContextImpl.context !== this.context) {
        return
      }

      this.emitted = true
      this.context.events.emit('success', this.payload(trigger));
    }

    private clearTimer() {
      if (this.timeoutId !== null) {
        window.clearTimeout(this.timeoutId)
        this.timeoutId = null
      }
    }

    handleDoneClick() {
      this.clearTimer()
      this.emitSuccess('user')
    }

    protected componentWillUnmount() {
      super.componentWillUnmount()
      this.clearTimer()
    }

    render() {
      if (!this.timeoutSet && this.timeout > 0) {
        this.timeoutSet = true
        this.timeoutId = window.setTimeout(() => {
          this.timeoutId = null
          this.emitSuccess('timeout')
        }, this.timeout * 1000)
      }

      const title = this.props.config.invoice ? 'Payment approved!' : "You're all set!"
      const description = this.props.config.invoice ? `You paid ${formatCurrency(this.props.config.invoice.amount, this.props.config.invoice.currency)}` : null

      return Main({ 
        config: this.props.config, 
        className: "success-page", 
        hideAmount: true,
        buttons: (() => {
          if (this.context.success.requiresAction) {
            return Button({ onclick: this.handleDoneClick.bind(this) }, 'Done');
          } else {
            return null;
          }
        })()
      },
        div({ className: 'success-message' },
          div({ className: 'tick-container' },
            div({ className: 'tick-background' },
            StatusTick({ state: 'completed' }),
            )
          ),
          div({ className: "header-container" },
            Header({ tag: 'h2' }, title),
            description && SubHeader({ tag: 'h3' }, description),
          ),
        ),
        ...(this.props.elements ? renderElements(this.props.elements) : []),
      )
    }
  }
}
