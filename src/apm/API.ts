module ProcessOut {
  export type FormFieldResponse =
    | {
      type: "email" | "text" | "digits"
      key: string
      label: string
      required: boolean
      min_length?: number
      max_length?: number
    }
    | {
      type: "phone"
      key: string
      label: string
      required: boolean
      dialing_codes: Array<{
        region_code: string;
        value: string;
      }>
    }
    | {
      type: "otp"
      key: string
      label: string
      max_length: number
      min_length: number
      required: true
      subtype: "digits" | "alphanumeric"
    }
    | {
      type: 'single-select'
      key: string
      label: string
      required: boolean
      available_values: Array<{
        value: string;
        label: string;
        preselected: boolean
      }>
    }
    | {
      type: 'boolean'
      key: string
      label: string
      required: boolean
    } & {}

  // Helper type to make IntelliSense more readable
  type Prettify<T> = {
    [K in keyof T]: T[K]
  } & {}

  // Single conditional with multiple branches - much cleaner
  type TransformFormField<T> = 
    T extends { type: "phone" }
      ? T & { dialing_codes: Array<{ region_code: string; value: string; name: string }> }
    : T

  export type FormFieldResult = Prettify<TransformFormField<FormFieldResponse>>

  export type FormData<O extends object> = {
    type: 'form',
    parameters: {
      parameter_definitions: Array<O>
    }
  }
  
  export type InstructionData = {
    type: 'instruction',
    instruction: 
      | {
        type: 'message',
        value: string,
        label?: string,
      }
      | {
        type: 'barcode',
        subtype: 'qr',
        value: string,
      }
  }

  export type APIElements<FormObjects extends object> = Array<FormData<FormObjects> | InstructionData>

  export type PaymentContext = {
    invoice: APIInvoice,
    payment_method: {
      display_name: string
      gateway_name: string
      logo: {
        light_url: {
          raster: string
          vector: string
        }
        dark_url: {
          raster: string
          vector: string
        }
      }
    }
  }
  export type APIInvoice = {
    currency: string,
    amount: string
  }

  export type Redirect = {
    hint: string,
    url: string,
    // Absent on older answers; treated as 'web'
    type?: 'web' | 'deep_link' | (string & {}) | null,
    // Stable id of the link within one action, chosen by the gateway; absent on older answers and on the legacy APM path
    key?: string,
    // Not read by the widget: web entries are always false
    confirmation_required?: boolean,
    deep_link?: { android?: { package_names: string[] } },
  }

  interface APIResponseBase<T extends FormFieldResponse | FormFieldResult> {
    // Identifies the step the payment is on; present on every apm-payment answer once the api sends it
    action_id?: string
    elements?: APIElements<T>
    redirect?: Redirect
    alternative_redirects?: Redirect[]
  }

  export interface APISuccessBase extends APIResponseBase<FormFieldResult> {
    success: true,
    state: "SUCCESS" | 'NEXT_STEP_REQUIRED' | 'PENDING' | 'REDIRECT' | 'AUTHORIZATION_PENDING' | 'CUSTOMER_ACTIONS_COMPLETED' | 'AUTHORIZED',
    // Present when the merchant must finalize the payment (authorize and/or capture)
    available_actions?: Array<'AUTHORIZE' | 'CAPTURE'>,
    customer_token?: { id: string },
    customer?: { id: string },
  }

  export interface APIRedirectBase extends APIResponseBase<FormFieldResult> {
    success: true,
    state: 'REDIRECT',
    redirect: Redirect
  }

  export interface APIValidationBase extends APIResponseBase<FormFieldResult> {
    success: false,
    state: "VALIDATION_ERROR",
    error: {
      code: string,
      message: string,
      invalid_fields: Array<{
        name: string,
        message: string
      }>
    }
  }
  export type APIFailureResponse = {
    success: false,
    state: "FAILURE",
    error: {
      code: string,
      message: string,
    }
  }

  export type AuthorizationSuccessResponse = APISuccessBase & PaymentContext;
  export type AuthorizationRedirectResponse = APIRedirectBase & PaymentContext;
  export type AuthorizationValidationResponse = APIValidationBase & PaymentContext;

  // Tokenization-specific response types (no PaymentContext)
  export type TokenizationSuccessResponse = APISuccessBase;
  export type TokenizationValidationResponse = APIValidationBase;

  interface NetworkValidationBase extends APIResponseBase<FormFieldResponse> {
    success: false,
    error_type: string,
    message: string;
    invalid_fields: Array<{
      name: string,
      message: string
    }>
  }

  type AuthorizationNetworkSuccessResponse = APISuccessBase & PaymentContext;
  type TokenizationNetworkSuccessResponse = APISuccessBase;

  type AuthorizationNetworkValidationResponse = NetworkValidationBase & PaymentContext;
  type TokenizationNetworkValidationResponse = NetworkValidationBase;


  type NetworkErrorResponse = {
    success: false,
    error_type: string,
    message: string;
  }

  export type AuthorizationNetworkResponse =
    | AuthorizationNetworkSuccessResponse
    | AuthorizationNetworkValidationResponse
    | NetworkErrorResponse

  export type TokenizationNetworkResponse =
    | TokenizationNetworkSuccessResponse
    | TokenizationNetworkValidationResponse
    | NetworkErrorResponse

  export type APIOptions<D extends object, V extends object> = {
    initialTimestamp?: number,
    serviceRetries?: number
    /**
     * Internal: when set, called instead of onFailure when the request got no usable answer from the api (network
     * error after retries, 5xx), the api was busy (409, 429) or the answer cannot be interpreted. See APIImpl.pollRedirect.
     */
    onNetworkFailure?: () => void,
    /** Internal: token of the redirect poll chain that issued the request, see APIImpl.pollRedirect. */
    redirectPollToken?: number,
    /** Internal: keys of the links already reported as failed in this request chain. */
    reportedFailedLinkKeys?: string[],
    /** Internal: number of failure reports sent in this request chain. */
    redirectFailureReports?: number,
    hasConfirmedPending?: boolean,
    hasReturnedFirstPending?: boolean,
    onSuccess?: (data: D) => void,
    onFailure?: (data: APIFailureResponse) => void,
    onError?: (data: V) => void,
  }

  export interface APIRequest{
    (options: APIOptions<
      AuthorizationSuccessResponse | TokenizationSuccessResponse | AuthorizationRedirectResponse,
      AuthorizationValidationResponse | TokenizationValidationResponse
    >): void
  }

  export type APMFinalizationAction = 'AUTHORIZE' | 'CAPTURE'

  export type APMFinalizationResult = {
    paymentState: string,
    availableActions?: Array<APMFinalizationAction>,
    customerTokenId?: string,
  }

  export type APMFinalizationFailure = {
    code: string,
    message: string,
  }

  const TIMEOUT = 1000;
  const DEFAULT_SERVICE_RETRIES = 5;
  // Guards against a gateway that keeps issuing unusable links
  const MAX_REDIRECT_FAILURE_REPORTS = 3;
  let INITIAL_MAX_RETRIES = 0
  let POLLING_TIMEOUT_ID: number | null = null
  let POLLING_CANCELLED = false // Add cancellation flag
  /** Bumped on each makeRequest and on cancelPolling so stale responses / timers cannot duplicate polls. */
  let POLLING_GENERATION = 0
  /** Polls scheduled since the last reset, drives the backoff. */
  let POLLING_ATTEMPT = 0
  /** Run wrapper of the scheduled poll, so a page-visible reset can run it at once. */
  let POLLING_NEXT: (() => void) | null = null
  /** The page became visible while a redirect poll request was in flight: the next scheduled poll runs at once. */
  let POLLING_RESET_PENDING = false
  let VISIBILITY_LISTENER_INSTALLED = false
  /** Token of the latest redirect poll chain (APIImpl.pollRedirect). */
  let REDIRECT_POLL_TOKEN = 0
  /** Token of the redirect poll chain that owns the pending timer / in-flight request, null when none does. */
  let POLLING_OWNER: number | null = null
  /** stop() of the latest redirect poll chain, so a new chain can end the previous one. */
  let REDIRECT_POLL_STOP: (() => void) | null = null
  /**
   * Redirect success report of the latest poll chain that the api did not acknowledge yet. getCurrentStepAfterRedirect
   * hands it to the reload once; a chain clears it only for its own token.
   */
  let PENDING_REDIRECT_REPORT: { token: number, key: string } | null = null
  /** Set when the redirect poll or the tab-close check reloads the step: the next load must not auto-open another tab. */
  let RELOAD_AFTER_REDIRECT_POLL = false

  /**
   * Compares two redirect urls by origin and path only: the api may put a fresh token in the query or hash of every
   * answer. Urls that do not parse (custom schemes) must match exactly.
   */
  const sameRedirectUrl = (a: string, b: string): boolean => {
    try {
      const first = new URL(a);
      const second = new URL(b);
      if (first.origin === 'null' || second.origin === 'null') {
        // Opaque origin (custom scheme): the origin says nothing, so only an exact match counts
        return a === b;
      }
      return first.origin === second.origin && first.pathname === second.pathname;
    } catch (e) {
      return a === b;
    }
  };

  /** The redirect step the customer was sent from; redirectKey and redirectType come from the link that was opened. */
  type RedirectBaseline = { actionId?: string, redirectUrl: string, redirectKey?: string, redirectType?: string | null };

  /** Missing or null type counts as 'web', as selectRedirect treats untyped entries. */
  const normalizeRedirectType = (type: string | null | undefined): string => {
    return type === undefined || type === null ? 'web' : type;
  };

  /**
   * True while the payment is still on the redirect step the customer was sent from. With an actionId the answers
   * carry the same action_id. Without one the answer must be a REDIRECT and, when both the baseline and the answer
   * link have a key, the same key and type (the url is not compared: the gateway may rebuild the link); otherwise
   * the same url.
   */
  const isStillOnStep = (
    baseline: RedirectBaseline,
    data: AuthorizationSuccessResponse | TokenizationSuccessResponse,
  ): boolean => {
    if (baseline.actionId) {
      return data.action_id === baseline.actionId;
    }
    if (data.state !== 'REDIRECT' || !data.redirect) {
      return false;
    }
    const answerKey = getRedirectKey(data.redirect);
    if (baseline.redirectKey && answerKey) {
      return answerKey === baseline.redirectKey && normalizeRedirectType(data.redirect.type) === normalizeRedirectType(baseline.redirectType);
    }
    return sameRedirectUrl(data.redirect.url, baseline.redirectUrl);
  };

  const POLLING_BASE_DELAY = 150;
  const POLLING_FACTOR = 1.45;
  const POLLING_MIN_DELAY = 3000;
  const POLLING_MAX_DELAY = 90000;

  /** Polling backoff shared with the mobile SDKs: 150ms * 1.45^attempt, clamped to [3s, 90s]. */
  const pollingDelay = (attempt: number): number => {
    const delay = POLLING_BASE_DELAY * Math.pow(POLLING_FACTOR, attempt);
    return Math.min(POLLING_MAX_DELAY, Math.max(POLLING_MIN_DELAY, delay));
  }

  /**
   * Schedules the next poll with backoff. When initialTimestamp is given the wait is shortened to the time
   * left until confirmation.timeout (+1ms, so the next answer is past the deadline). The callback is skipped
   * if polling was cancelled or a newer request started (gen is the generation of the scheduling request).
   */
  const schedulePoll = (callback: () => void, initialTimestamp?: number, gen: number = POLLING_GENERATION): void => {
    if (POLLING_CANCELLED || gen !== POLLING_GENERATION) {
      return;
    }

    let delay: number;
    if (POLLING_RESET_PENDING) {
      POLLING_RESET_PENDING = false;
      POLLING_ATTEMPT = 0;
      delay = 0;
    } else {
      delay = pollingDelay(POLLING_ATTEMPT++);
    }
    if (initialTimestamp) {
      const remaining = ContextImpl.context.confirmation.timeout * 1000 - (Date.now() - initialTimestamp) + 1;
      delay = Math.max(0, Math.min(delay, remaining));
    }

    if (POLLING_TIMEOUT_ID) {
      window.clearTimeout(POLLING_TIMEOUT_ID);
    }

    const run = () => {
      POLLING_TIMEOUT_ID = null;
      POLLING_NEXT = null;
      if (!POLLING_CANCELLED && gen === POLLING_GENERATION) {
        callback();
      }
    };
    POLLING_NEXT = run;
    POLLING_TIMEOUT_ID = window.setTimeout(run, delay);

    if (!VISIBILITY_LISTENER_INSTALLED && typeof document !== 'undefined') {
      VISIBILITY_LISTENER_INSTALLED = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          APIImpl.resetPollingBackoff();
        }
      });
    }
  }
  /**
   * available_actions from the latest success-shaped api answer (makeRequest or finalize), bound to the invoice
   * it came from; error/validation answers leave it as is. Gates authorize()/capture().
   */
  let LAST_AVAILABLE_ACTIONS: { invoiceId: string | undefined, actions: Array<APMFinalizationAction> } = { invoiceId: undefined, actions: [] }
  /** Bumped on each initialise so a stale finalize answer cannot overwrite the actions of a newer session. */
  let FINALIZE_GENERATION = 0
  /** True while an authorize/capture request is in flight. */
  let FINALIZING = false

  // A non-array `alternative_redirects` counts as absent
  const getAlternativeRedirects = (response: { alternative_redirects?: unknown }): Redirect[] => {
    return response && Array.isArray(response.alternative_redirects) ? response.alternative_redirects : [];
  }

  // Without a URL constructor (ie8) the parse check is skipped and only the regex checks apply
  // The parse check is best-effort for deep links: browsers parse non-special schemes differently (older Chrome accepts
  // `revolut://[`), so it can only let a malformed link through, never reject a valid one.
  const isParsableUrl = (url: string): boolean => {
    if (typeof URL !== 'function') {
      return true;
    }
    try {
      new URL(url);
      return true;
    } catch (e) {
      return false;
    }
  }

  const isHttpUrl = (url: unknown): boolean => typeof url === 'string' && /^https?:\/\//i.test(url) && isParsableUrl(url);

  /**
   * The url of a deep link reaches window.open, so schemes that run script or expose local or in-page content
   * are blocked. Every other scheme (app schemes, Universal Links over http(s)) is allowed.
   */
  const BLOCKED_SCHEMES = /^(javascript|data|vbscript|file|filesystem|blob|about):/i;

  const isSafeDeepLinkUrl = (url: unknown): boolean => {
    if (typeof url !== 'string') {
      return false;
    }
    // Browsers strip leading C0 control characters and spaces (not other whitespace such as NBSP) before parsing the scheme
    // eslint-disable-next-line no-control-regex
    const trimmed = url.replace(/^[\u0000- ]+/, '');
    return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !BLOCKED_SCHEMES.test(trimmed) && isParsableUrl(url);
  }

  // Request field names of the redirect outcome report; agreed with the api but not final
  const REDIRECT_REPORT_KEY_FIELD = 'key';
  const REDIRECT_REPORT_FAILED_KEYS_FIELD = 'failed_link_keys';

  /** Body of the report that the customer reached the PSP through the link with this key. */
  export const buildRedirectSuccessReport = (key: string): Record<string, unknown> => {
    const report: Record<string, unknown> = { success: true };
    report[REDIRECT_REPORT_KEY_FIELD] = key;
    return report;
  };

  /** Body of the report that none of the links with these keys could be opened. */
  export const buildRedirectFailureReport = (keys: string[]): Record<string, unknown> => {
    const report: Record<string, unknown> = { success: false, failure_reason: 'error' };
    report[REDIRECT_REPORT_FAILED_KEYS_FIELD] = keys.slice();
    return report;
  };

  /** The key of a redirect link, or undefined when it is missing, null, not a string or empty. */
  export const getRedirectKey = (redirect: Redirect | undefined | null): string | undefined => {
    if (redirect && typeof redirect.key === 'string' && redirect.key !== '') {
      return redirect.key;
    }
    return undefined;
  }

  /**
   * Picks the link the widget opens from `[redirect, ...alternative_redirects]`, skipping null entries.
   * 1. The first web link: type 'web' or no type, with an http(s) URL that parses.
   * 2. Otherwise the first 'deep_link' whose URL has a scheme that is not blocked and parses.
   * A URL that fails `new URL` is skipped (the parse check is skipped when URL is unavailable).
   * 3. Otherwise undefined. Unknown types are never returned.
   */
  export const selectRedirect = (response: { redirect?: Redirect, alternative_redirects?: Redirect[] }): Redirect | undefined => {
    const candidates: Redirect[] = [];
    if (response && response.redirect) {
      candidates.push(response.redirect);
    }
    getAlternativeRedirects(response).forEach(entry => candidates.push(entry));

    const valid = candidates.filter(entry => entry && typeof entry === 'object');

    for (let i = 0; i < valid.length; i++) {
      const entry = valid[i];
      if ((entry.type === 'web' || entry.type === undefined || entry.type === null) && isHttpUrl(entry.url)) {
        return entry;
      }
    }

    for (let i = 0; i < valid.length; i++) {
      const entry = valid[i];
      if (entry.type === 'deep_link' && isSafeDeepLinkUrl(entry.url)) {
        return entry;
      }
    }

    return undefined;
  }

  // AUTHORIZATION_PENDING (provider is authorizing) is treated exactly like PENDING by the widget
  export const isPendingState = (state: string | undefined): boolean => {
    return state === 'PENDING' || state === 'AUTHORIZATION_PENDING';
  }

  // States after which the customer has nothing left to do; the widget shows the success view
  const isCompletedState = (state: string | undefined): state is 'SUCCESS' | 'AUTHORIZED' | 'CUSTOMER_ACTIONS_COMPLETED' => {
    return state === 'SUCCESS' || state === 'AUTHORIZED' || state === 'CUSTOMER_ACTIONS_COMPLETED';
  }

  const isErrorResponse = (data: AuthorizationNetworkResponse | TokenizationNetworkResponse): data is NetworkErrorResponse => {
    const hasInvalidFields = 'invalid_fields' in data;
    const hasErrorType = 'error_type' in data;
    const hasState = 'state' in data;
    return (
      (hasState && (data as any).state === 'FAILED') ||
      (data.success === false && !hasInvalidFields && !(hasErrorType && data.error_type.startsWith('request.validation.')))
    )
  }

  const isValidationResponse = (data: AuthorizationNetworkResponse): data is AuthorizationNetworkValidationResponse => {
    return data.success === false && ('invalid_fields' in data || data.error_type.startsWith('request.validation.'));
  }

  const isTokenizationValidationResponse = (data: TokenizationNetworkResponse): data is TokenizationNetworkValidationResponse => {
    return data.success === false && ('invalid_fields' in data || data.error_type.startsWith('request.validation.'));
  }

  const handleError = (request: string, data: NetworkErrorResponse, options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>) => {
    if (!data.error_type) {
      const isMismatch = (data as any).state === 'FAILED' && (data as any).success === true;
      let message = `${request} failed`;
      
      if (isMismatch) {
        message = `${request} failed, state and success are mismatched.`;
      }

      ContextImpl.context.logger.error({
        host: window && window.location && window.location.host || '',
        fileName: 'API.ts',
        lineNumber: 208,
        message,
        category: 'APM - API'
      })

      const defaultError = {
        success: false as const,
        state: 'FAILURE' as const,
        error: {
          code: data.error_type,
          message: data.message
        }
      };
      
      options.onFailure && options.onFailure(defaultError);
      return
    }

    switch (data.error_type) {
      case 'request.route-not-found':
        ContextImpl.context.logger.error({
          host: window && window.location && window.location.host || '',
          fileName: 'API.ts',
          lineNumber: 208,
          message: `${request} failed as route does not exist`,
          category: 'APM - API'
        })
        
        const routeNotFoundError = {
          success: false as const,
          state: 'FAILURE' as const,
          error: {
            code: 'processout-js.request.route-not-found',
            message: 'We were unable to connect to our API. Please contact support if you think this is an error.',
          }
        };
        
        options.onFailure && options.onFailure(routeNotFoundError);
        break;
      default: {
        ContextImpl.context.logger.error({
          host: window && window.location && window.location.host || '',
          fileName: 'API.ts',
          lineNumber: 208,
          message: `${request} failed because of an error: ${data.message}`,
          category: 'APM - API'
        })
        
        const defaultError = {
          success: false as const,
          state: 'FAILURE' as const,
          error: {
            code: data.error_type,
            message: data.message
          }
        };
        
        options.onFailure && options.onFailure(defaultError);
        break;
      }
    }
    return
  }

  export class APIImpl {
    private constructor() {}

    public static initialise(options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>) {
      LAST_AVAILABLE_ACTIONS = { invoiceId: undefined, actions: [] };
      FINALIZE_GENERATION++;
      POLLING_ATTEMPT = 0;

      const context = ContextImpl.context;
      const flow = context.flow;
      let source = undefined;
      const body: Record<string, any> = {};

      if (flow === 'authorization') {
        source = context.customerTokenId;
      }

      body.gateway_configuration_id = context.gatewayConfigurationId;
      body.source = source;

      if (context.flow === 'authorization' && context.saveSource === true) {
        body.save_source = true;
      }

      return this.post(body, {
        ...options,
        hasReturnedFirstPending: false,
      })
    }

    public static getCurrentStep(options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>) {
      return this.post(this.currentStepBody(), options)
    }

    /**
     * Step loader for the reload after the redirect tab posted back. When a redirect poll chain has not been
     * answered by the api yet, the redirect success report would be lost with the reload, so the reload carries it
     * once, in the same request as the gateway return (when given). The body is built when the loader runs, so
     * a report that was acknowledged in the meantime is not sent again. redirectKey is the key of the link the
     * reloading view opened: the report is only attached when it is the pending one, so a key left over from a chain
     * of another link (e.g. after the tab-close check found the payment still on the step) is never sent for a later
     * step. The pending report is dropped whenever the loader runs.
     */
    public static getCurrentStepAfterRedirect(redirectResult?: string, redirectKey?: string) {
      return (options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>) => {
        const body: Record<string, unknown> = { ...this.currentStepBody() }
        if (redirectResult !== undefined) {
          body._redirect_result = redirectResult
        }
        if (PENDING_REDIRECT_REPORT && redirectKey && PENDING_REDIRECT_REPORT.key === redirectKey) {
          body.redirect = buildRedirectSuccessReport(PENDING_REDIRECT_REPORT.key)
        }
        PENDING_REDIRECT_REPORT = null
        return this.post(body, options)
      }
    }

    /**
     * Current-step request that also carries a redirect outcome report. A redirect poll carries the success report
     * until the api answered; makeRequest sends the failure report when no candidate link was usable.
     */
    private static getCurrentStepWithRedirectReport(
      redirect: Record<string, unknown>,
      options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>,
    ) {
      return this.post({ ...this.currentStepBody(), redirect }, options)
    }

    private static currentStepBody() {
      const context = ContextImpl.context;
      let source = undefined;

      if (context.flow === 'authorization') {
        source = context.customerTokenId;
      }

      return {
        gateway_configuration_id: context.gatewayConfigurationId,
        source,
      };
    }
    
    public static sendFormData<F extends Record<string, unknown> = Record<string, unknown>>(formData: F) {
      return (options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>) => {
        POLLING_ATTEMPT = 0;
        const context = ContextImpl.context;
        const data ={
          gateway_configuration_id: context.gatewayConfigurationId,
          submit_data: { parameters: formData }
        };
        
        return this.post(data, options)
      }
    }

    /**
     * Headless authorize/capture of the invoice once the widget ended with a finalizable state.
     * Renders nothing, emits no event and does not poll.
     */
    public static finalize(
      action: APMFinalizationAction,
      onDone: (result: APMFinalizationResult) => void,
      onError: (failure: APMFinalizationFailure) => void,
      ownerContext: APMContext
    ): void {
      const context = ContextImpl.context;

      if (ownerContext !== context) {
        onError({
          code: 'processout-js.apm.stale-instance',
          message: 'This widget instance is no longer active. Use the latest APM instance to authorize or capture.',
        });
        return;
      }

      if (context.flow !== 'authorization') {
        onError({
          code: 'processout-js.apm.finalization-not-supported',
          message: 'Authorize and capture are only supported in the authorization flow.',
        });
        return;
      }

      if (FINALIZING) {
        onError({
          code: 'processout-js.apm.finalization-in-progress',
          message: 'Another authorize or capture request is still in progress.',
        });
        return;
      }

      const boundActions = LAST_AVAILABLE_ACTIONS.invoiceId === context.invoiceId ? LAST_AVAILABLE_ACTIONS.actions : [];

      if (boundActions.indexOf(action) === -1) {
        onError({
          code: 'processout-js.apm.action-not-available',
          message: `The ${action} action is not available for this payment.`,
        });
        return;
      }

      const endpoint = ['invoices', context.invoiceId, action.toLowerCase()].join('/');
      const clientSecret = context.clientSecret;
      const generation = FINALIZE_GENERATION;
      const invoiceId = context.invoiceId;

      FINALIZING = true;

      context.poClient.apiRequest(
        'POST',
        endpoint,
        {},
        (response: any) => {
          FINALIZING = false;

          if (!response || response.success !== true) {
            onError({
              code: (response && response.error_type) || 'processout-js.apm.finalization-failed',
              message: (response && response.message) || '',
            });
            return;
          }

          const apm = response.apm;

          if (!apm) {
            onDone({ paymentState: 'UNKNOWN' });
            return;
          }

          if (generation === FINALIZE_GENERATION && context === ContextImpl.context) {
            LAST_AVAILABLE_ACTIONS = { invoiceId, actions: (apm.available_actions || []).slice() };
          }

          const result: APMFinalizationResult = { paymentState: apm.state };
          if (apm.available_actions && apm.available_actions.length > 0) {
            result.availableActions = apm.available_actions;
          }
          if (apm.customer_token && apm.customer_token.id) {
            result.customerTokenId = apm.customer_token.id;
          }
          onDone(result);
        },
        (req: any, _, errorCode) => {
          FINALIZING = false;

          const body = req && req.response;
          onError({
            code: (body && body.error_type) || errorCode || 'processout-js.internal-server-error',
            message: (body && body.message) || 'Internal server error. Please contact support.',
          });
        },
        0,
        clientSecret ? { clientSecret } : undefined
      );
    }

    private static get(
      pathOrOptions: string | APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse> = '',
      options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse> = {}
    ): void {
      this.makeRequest('GET', pathOrOptions, {}, options);
    }

    private static post<T extends Record<string, any> = Record<string, any>>(
      data: T, 
      pathOrOptions: string | APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse> = '', 
      options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse> = {}
    ) {
      this.makeRequest('POST', pathOrOptions, data, options);
    }

    private static makeRequest<T extends Record<string, any> = Record<string, any>>(
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      pathOrOptions: string | APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse>,
      data: T = {} as T,
      options: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse> = {}
    ): void {
      let path: string;
      let internalOptions: APIOptions<AuthorizationSuccessResponse | TokenizationSuccessResponse, AuthorizationValidationResponse | TokenizationValidationResponse> = {
        initialTimestamp: Date.now(),
        serviceRetries: DEFAULT_SERVICE_RETRIES,
        hasReturnedFirstPending: !!storage.get('pending.startTime'),
        ...options,
      };

      if (typeof pathOrOptions === 'string') {
        path = pathOrOptions;
      } else {
        internalOptions = {
          ...internalOptions,
          ...pathOrOptions,
        };
      }

      const requestGen = ++POLLING_GENERATION;
      if (POLLING_TIMEOUT_ID) {
        window.clearTimeout(POLLING_TIMEOUT_ID);
        POLLING_TIMEOUT_ID = null;
        POLLING_NEXT = null;
      }
      POLLING_CANCELLED = false;
      POLLING_OWNER = internalOptions.redirectPollToken === undefined ? null : internalOptions.redirectPollToken;
      if (internalOptions.redirectPollToken === undefined) {
        POLLING_RESET_PENDING = false;
      }

      if (INITIAL_MAX_RETRIES === 0) {
        INITIAL_MAX_RETRIES = internalOptions.serviceRetries;
      }

      const context = ContextImpl.context;
      
      // Build endpoint based on flow type
      let endpoint = ['customers', context.customerId, 'apm-tokens', context.customerTokenId, 'tokenize'].join('/');

      if (context.flow === 'authorization') {
        endpoint = ['invoices', context.invoiceId, 'apm-payment', path].filter(part => !!part).join('/')

        if (context.customerTokenId && method === 'GET') {
          endpoint += `?source=${context.customerTokenId}`
        }
      }

      const clientSecret = context.flow === 'authorization' ? context.clientSecret : undefined;

      // Redirect poll only: no usable answer or api busy. Ends the request without onFailure, the chain retries later.
      const reportNetworkFailure = () => {
        INITIAL_MAX_RETRIES = 0;
        if (POLLING_TIMEOUT_ID) {
          window.clearTimeout(POLLING_TIMEOUT_ID);
          POLLING_TIMEOUT_ID = null;
          POLLING_NEXT = null;
        }
        internalOptions.onNetworkFailure();
      };

      ContextImpl.context.poClient.apiRequest(
        method,
        endpoint,
        data,
        (apiResponse: AuthorizationNetworkResponse | TokenizationNetworkResponse, req?: { status?: number }) => {
          if (requestGen !== POLLING_GENERATION) {
            return;
          }

          // apiRequest hands every completed http answer to this callback, whatever its status; only a request that
          // is dead (no answer) reaches the error callback. 409 is the api lock being busy (PaymentSimultaneouslyProcessedError),
          // 429 is rate limiting and 5xx is a server error.
          if (internalOptions.onNetworkFailure && req && (req.status === 409 || req.status === 429 || req.status >= 500)) {
            reportNetworkFailure();
            return;
          }

          // An answer that is not a plain object, or has neither a state nor success: false (e.g. an empty body from
          // a proxy page), cannot tell where the payment is: retry instead of ending the step.
          if (
            internalOptions.onNetworkFailure &&
            (!apiResponse || typeof apiResponse !== 'object' || Array.isArray(apiResponse) ||
              (!('state' in apiResponse) && (apiResponse as any).success !== false))
          ) {
            reportNetworkFailure();
            return;
          }

          if (isErrorResponse(apiResponse)) {
            INITIAL_MAX_RETRIES = 0;
            
            // Clear polling timeout since we have an error
            if (POLLING_TIMEOUT_ID) {
              window.clearTimeout(POLLING_TIMEOUT_ID);
              POLLING_TIMEOUT_ID = null;
              POLLING_NEXT = null;
            }
            
            handleError(`${method} ${endpoint}`, apiResponse, internalOptions);
            return;
          }

          // Handle validation responses based on flow type
          let isValidation = isTokenizationValidationResponse(apiResponse as TokenizationNetworkResponse);

          if (context.flow === 'authorization') {
            isValidation = isValidationResponse(apiResponse as AuthorizationNetworkResponse);
          }
          
          if (isValidation) {
            INITIAL_MAX_RETRIES = 0;

            // Clear polling timeout since we have a validation error
            if (POLLING_TIMEOUT_ID) {
              window.clearTimeout(POLLING_TIMEOUT_ID);
              POLLING_TIMEOUT_ID = null;
              POLLING_NEXT = null;
            }

            const result = this.transformResponse(apiResponse as any);
            const errorData = {
              success: false as const,
              state: 'VALIDATION_ERROR' as const,
              elements: result.elements,
              error: {
                code: 'processout-js.apm.validation-error',
                message: 'Validation error',
                invalid_fields: (apiResponse as any).invalid_fields || Object.keys((apiResponse as any).error && (apiResponse as any).error.parameters || {}).reduce((acc, name) => {
                  acc.push({
                    name,
                    message: (apiResponse as any).error.parameters[name].detail
                  })
                  return acc;
                }, []),
              }
            };

            // Add all payment fields (PaymentContext + payment data)
            const errorWithPaymentData = this.addPaymentFields(errorData, apiResponse);
            internalOptions.onError && internalOptions.onError(errorWithPaymentData as any);
            return;
          }

          if (context === ContextImpl.context) {
            LAST_AVAILABLE_ACTIONS = {
              invoiceId: context.invoiceId,
              actions: ((apiResponse as APISuccessBase).available_actions || []).slice(),
            };
          }

          if (isPendingState(apiResponse.state)) {
            // Reset cancellation flag when we get a PENDING response - this is when we need to start/resume polling
            POLLING_CANCELLED = false;

            if (internalOptions.redirectPollToken !== undefined) {
              // Redirect poll: the chain alone schedules the next poll and owns the timeout
              internalOptions.onSuccess && internalOptions.onSuccess(this.transformResponse(apiResponse));
              return;
            }

            if (internalOptions.initialTimestamp) {
              const currentTimestamp = Date.now();
              const elapsedTime = currentTimestamp - internalOptions.initialTimestamp;
              if (elapsedTime > ContextImpl.context.confirmation.timeout * 1000) {
                INITIAL_MAX_RETRIES = 0;

                // Clear polling timeout since we're timing out
                if (POLLING_TIMEOUT_ID) {
                  window.clearTimeout(POLLING_TIMEOUT_ID);
                  POLLING_TIMEOUT_ID = null;
                  POLLING_NEXT = null;
                }

                const timeoutError = {
                  success: false as const,
                  state: 'FAILURE' as const,
                  error: {
                    code: 'processout-js.apm.polling-reached',
                    message: 'Timeout reached while polling for APM payment status',
                  },
                };

                // Include payment data in timeout error
                const timeoutErrorWithPaymentData = this.addPaymentFields(timeoutError, apiResponse);
                internalOptions.onFailure && internalOptions.onFailure(timeoutErrorWithPaymentData);
                return;
              }
            }

            // Return on first PENDING response OR anytime there are elements
            const shouldReturn = !internalOptions.hasReturnedFirstPending || apiResponse.elements;
            
            if (shouldReturn) {
              if (!internalOptions.hasReturnedFirstPending) {
                internalOptions.hasReturnedFirstPending = true;
              }
              
              internalOptions.onSuccess && internalOptions.onSuccess(this.transformResponse(apiResponse));
              if (requestGen !== POLLING_GENERATION) {
                // The callback started a newer request, which owns the polling state now
                return;
              }
              if (ContextImpl.context.confirmation.requiresAction && !storage.get('pending.startTime')) {
                INITIAL_MAX_RETRIES = 0;
                return
              }
            }

            // Continue polling in background (only if not cancelled and this chain is still current)
            schedulePoll(() => {
              internalOptions.serviceRetries = INITIAL_MAX_RETRIES
              this.getCurrentStep(internalOptions);
            }, internalOptions.initialTimestamp, requestGen);
            return;
          }

          INITIAL_MAX_RETRIES = 0;
          POLLING_ATTEMPT = 0;
          if (internalOptions.redirectPollToken === undefined) {
            POLLING_RESET_PENDING = false;
          }

          // Clear polling timeout since we're done
          if (POLLING_TIMEOUT_ID) {
            window.clearTimeout(POLLING_TIMEOUT_ID);
            POLLING_TIMEOUT_ID = null;
            POLLING_NEXT = null;
          }
          
          if (isCompletedState(apiResponse.state) && !ContextImpl.context.success.enabled) {
            if (internalOptions.redirectPollToken !== undefined) {
              // Redirect poll: report it so the caller reloads the step, and that reload emits success once.
              internalOptions.onSuccess && internalOptions.onSuccess(this.transformResponse(apiResponse));
              return;
            }
            storage.remove('pending.startTime')
            const payload: ProcessOut.APMEvents['success'] = {
              trigger: 'immediate',
              paymentState: apiResponse.state,
            };
            const availableActions = (apiResponse as APISuccessBase).available_actions;
            if (availableActions && availableActions.length > 0) {
              payload.availableActions = availableActions;
            }
            if (apiResponse.customer_token && apiResponse.customer_token.id) {
              payload.customerTokenId = apiResponse.customer_token.id;
            }
            ContextImpl.context.events.emit('success', payload);
            return;
          }

          const redirectResponse = apiResponse as { redirect?: Redirect, alternative_redirects?: Redirect[] };
          const hasRedirect = !!redirectResponse.redirect || getAlternativeRedirects(redirectResponse).length > 0;
          const elements = (apiResponse as { elements?: unknown }).elements;
          const hasElements = Array.isArray(elements) ? elements.length > 0 : !!elements;
          // An empty alternative_redirects array with nothing else to show is a redirect step with no usable link
          const emptyRedirectStep = Array.isArray(redirectResponse.alternative_redirects) && !hasRedirect && !hasElements;
          if (apiResponse.state === 'NEXT_STEP_REQUIRED' && (hasRedirect || emptyRedirectStep)) {
            const selectedRedirect = selectRedirect(redirectResponse);

            if (!selectedRedirect) {
              // Only the types are logged: the URLs carry tokens
              const offered: string[] = [];
              if (redirectResponse.redirect) {
                offered.push(String(redirectResponse.redirect.type || 'unknown'));
              }
              getAlternativeRedirects(redirectResponse).forEach(entry => offered.push(String(entry && entry.type || 'unknown')));

              ContextImpl.context.logger.error({
                host: window && window.location && window.location.host || '',
                fileName: 'API.ts',
                lineNumber: 0,
                message: `${method} ${endpoint} returned no supported redirect, offered types: ${offered.length > 0 ? offered.join(', ') : 'none'}`,
                category: 'APM - API'
              });

              // Report every keyed candidate as failed and render the api's answer: only when new keys appear, at most
              // MAX_REDIRECT_FAILURE_REPORTS times per chain, and never from a redirect poll (its failure path makes the
              // view reload the step, which does the report)
              const failedKeys: string[] = [];
              [redirectResponse.redirect, ...getAlternativeRedirects(redirectResponse)].forEach(entry => {
                if (entry && typeof entry === 'object') {
                  const key = getRedirectKey(entry);
                  if (key !== undefined) {
                    failedKeys.push(key);
                  }
                }
              });

              // The api omits failed links, so an answer with only already-reported keys is stale and fails locally;
              // a new action with new keys is reported again
              const previousKeys = internalOptions.reportedFailedLinkKeys || [];
              const newKeys = failedKeys.filter((key, index) => failedKeys.indexOf(key) === index && previousKeys.indexOf(key) === -1);
              const reportCount = internalOptions.redirectFailureReports || 0;

              if (
                failedKeys.length > 0 &&
                internalOptions.redirectPollToken === undefined &&
                newKeys.length > 0 &&
                reportCount < MAX_REDIRECT_FAILURE_REPORTS
              ) {
                // The report gets a fresh network retry budget; the initial timestamp is kept so the polling timeout carries on
                this.getCurrentStepWithRedirectReport(buildRedirectFailureReport(failedKeys), {
                  ...internalOptions,
                  serviceRetries: DEFAULT_SERVICE_RETRIES,
                  reportedFailedLinkKeys: [...previousKeys, ...newKeys],
                  redirectFailureReports: reportCount + 1,
                });
                return;
              }

              const redirectError = {
                success: false as const,
                state: 'FAILURE' as const,
                error: {
                  code: 'processout-js.apm.redirect-not-supported',
                  message: 'No supported redirect is available for this payment method',
                },
              };

              internalOptions.onFailure && internalOptions.onFailure(this.addPaymentFields(redirectError, apiResponse));
              return;
            }

            internalOptions.onSuccess && internalOptions.onSuccess(this.transformResponse(
              {
                ...apiResponse,
                state: 'REDIRECT',
                redirect: selectedRedirect,
              } as AuthorizationNetworkSuccessResponse
            ));
            return
          }

          internalOptions.onSuccess && internalOptions.onSuccess(this.transformResponse(apiResponse));
          return;
        },
        (req, _, errorCode) => {
          if (requestGen !== POLLING_GENERATION) {
            return;
          }

          if ((req.status === 0 || req.status > 500) && internalOptions.serviceRetries > 0) {
            const retryGen = POLLING_GENERATION;
            setTimeout(() => {
              if (retryGen !== POLLING_GENERATION) {
                return;
              }
              internalOptions.serviceRetries--;
              // Pass the options only through the 4th argument: spreading them from pathOrOptions would restore the original serviceRetries and retry forever
              this.makeRequest(method, typeof pathOrOptions === 'string' ? pathOrOptions : '', data, internalOptions)
            }, TIMEOUT * ((INITIAL_MAX_RETRIES - internalOptions.serviceRetries) + 1));
            return
          }

          if (internalOptions.onNetworkFailure && (req.status === 0 || req.status === 409 || req.status === 429 || req.status >= 500)) {
            reportNetworkFailure();
            return;
          }

          INITIAL_MAX_RETRIES = 0;
          
          // Clear polling timeout since we have a network error
          if (POLLING_TIMEOUT_ID) {
            window.clearTimeout(POLLING_TIMEOUT_ID);
            POLLING_TIMEOUT_ID = null;
            POLLING_NEXT = null;
          }
          
          const networkError = {
            success: false as const,
            state: 'FAILURE' as const,
            error:
              req.response || {
                code: errorCode || 'processout-js.internal-server-error',
                message: 'Internal server error. Please contact support.',
              },
          };

          // Include payment data in network error if available
          let networkErrorWithPaymentData = networkError;

          if (req.response) {
            networkErrorWithPaymentData = this.addPaymentFields(networkError, req.response)
          }

          internalOptions.onFailure && internalOptions.onFailure(networkErrorWithPaymentData);
        },
        0,
        clientSecret ? { clientSecret } : undefined
      );
    }

    private static transformResponse = <D extends AuthorizationSuccessResponse | TokenizationSuccessResponse>(response: AuthorizationNetworkSuccessResponse | TokenizationNetworkSuccessResponse): D => {
      let result = { ...response } as any

      if (result.elements) {
        result.elements = response.elements.map(element => {
          if (element.type === 'form') {
            const fields = element.parameters.parameter_definitions.map(field => {
              if (field.type === 'phone') {
                return {
                  ...field,
                  dialing_codes: field.dialing_codes
                    .map((codes) => ({
                      ...codes,
                      name: COUNTRY_DICT[codes.region_code] || codes.region_code
                    }))
                    .sort((a, b) => {
                      if (a.name < b.name) { return -1; }
                      if (a.name > b.name) { return 1; }
                      return 0;
                    })
                }
              }

              return field
            })

            element.parameters.parameter_definitions = fields
          }

          return element
        })
      }

      return this.addPaymentFields(result, response)
    }

    /**
     * Drops state tied to the previous widget. The context is global, so a poll
     * or retry timer left over from an old widget would otherwise fire against
     * the new widget's context and callbacks.
     * FINALIZING is left as is on purpose: a finalize still in flight from the old
     * widget blocks the new widget's finalize until it settles, which is safer than
     * two concurrent finalize calls on the same invoice.
     */
    public static resetForNewInstance(): void {
      APIImpl.cancelPolling();
      LAST_AVAILABLE_ACTIONS = { invoiceId: undefined, actions: [] };
      FINALIZE_GENERATION++;
      RELOAD_AFTER_REDIRECT_POLL = false;
    }

    /** Marks that the next load is a reload caused by the redirect poll or the tab-close check. */
    public static markReloadAfterRedirectPoll(): void {
      RELOAD_AFTER_REDIRECT_POLL = true;
    }

    /** Returns whether the next load was marked, and clears the mark so it applies to one load only. */
    public static takeReloadAfterRedirectPoll(): boolean {
      const marked = RELOAD_AFTER_REDIRECT_POLL;
      RELOAD_AFTER_REDIRECT_POLL = false;
      return marked;
    }

    public static cancelPolling(): void {
      POLLING_CANCELLED = true;
      POLLING_RESET_PENDING = false;
      POLLING_GENERATION++;
      if (POLLING_TIMEOUT_ID) {
        window.clearTimeout(POLLING_TIMEOUT_ID);
        POLLING_TIMEOUT_ID = null;
        POLLING_NEXT = null;
      }
      INITIAL_MAX_RETRIES = 0;
      POLLING_ATTEMPT = 0;
      POLLING_OWNER = null;
      PENDING_REDIRECT_REPORT = null;
    }

    /**
     * Polls the payment with the shared backoff while the customer is on the redirect step, to detect a payment that
     * finished without the redirect tab posting back (deep link into an app, return through a third tab).
     * baseline describes the step the customer is on: with an actionId the payment is still on it while the answers
     * carry the same action_id, otherwise while the answer is a REDIRECT with the same key and type (when both links
     * have a key) or to the same url.
     * onLeftRedirect is called once when the payment left that step, when an answer is a validation or api error
     * (the caller reloads the step, which shows the real outcome). Network errors, 5xx, 409 and 429 (api busy) and
     * answers that cannot be interpreted (not an object, no state and not success: false) are retried at the next
     * backoff step. Reaching confirmation.timeout ends the chain silently, and so does an answer that arrives after it
     * (the customer is not sent back to the step then). Returns stop(), which only
     * cancels this chain: a newer request (e.g. the reload) is left alone.
     * Only called once the redirect tab opened, hence with a baseline.redirectKey the chain's requests carry the
     * report that the customer reached the PSP through that link, until the api answered once (a network failure
     * is no answer: the next poll sends it again). The answer is handled like any poll answer. When the redirect tab
     * posts back before the api answered, the report is handed to the reload (getCurrentStepAfterRedirect).
     * The reload can repeat a report whose poll was still in flight at that moment (stop() drops that answer), so the
     * api sees the same key twice: it is the same success report, sent until acknowledged.
     */
    public static pollRedirect(baseline: RedirectBaseline, onLeftRedirect: () => void): () => void {
      if (REDIRECT_POLL_STOP) {
        REDIRECT_POLL_STOP();
      }

      const token = ++REDIRECT_POLL_TOKEN;
      let active = true;
      PENDING_REDIRECT_REPORT = baseline.redirectKey ? { token, key: baseline.redirectKey } : null;
      POLLING_RESET_PENDING = false;
      // The shared backoff counter is reset by every non-pending answer, so the chain keeps its own count.
      let attempt = 0;
      const startedAt = Date.now();
      // Whether the api answered a request of this chain (the redirect report is sent until it did)
      let answered = false;

      const markAnswered = () => {
        answered = true;
        // Defensive: a stale chain's answer is dropped before it gets here, but it must never clear a newer key
        if (PENDING_REDIRECT_REPORT && PENDING_REDIRECT_REPORT.token === token) {
          PENDING_REDIRECT_REPORT = null;
        }
      };

      const timedOut = () => Date.now() - startedAt >= ContextImpl.context.confirmation.timeout * 1000;

      // Ends the chain without reporting anything: the redirect tab's own postMessage path keeps working.
      const end = () => {
        active = false;
        if (POLLING_OWNER === token) {
          POLLING_OWNER = null;
          POLLING_RESET_PENDING = false;
        }
      };

      // Generation of the chain's own latest request / timer: stop() only bumps it while it is still current
      // -1 until the chain sent a request: before that it has nothing in flight to invalidate
      let ownGeneration = -1;

      const stop = () => {
        if (!active) {
          return;
        }
        active = false;
        if (POLLING_OWNER === token) {
          if (POLLING_TIMEOUT_ID) {
            window.clearTimeout(POLLING_TIMEOUT_ID);
            POLLING_TIMEOUT_ID = null;
          }
          POLLING_NEXT = null;
          // Invalidates an in-flight request or retry of this chain, unless a newer request took over
          if (ownGeneration !== -1 && POLLING_GENERATION === ownGeneration) {
            POLLING_GENERATION++;
          }
          INITIAL_MAX_RETRIES = 0;
          POLLING_OWNER = null;
          POLLING_RESET_PENDING = false;
        }
      };

      const leave = () => {
        if (!active) {
          return;
        }
        if (timedOut()) {
          end();
          return;
        }
        active = false;
        // Also kills the pending-poll continuation inside makeRequest when the answer was PENDING
        APIImpl.cancelPolling();
        onLeftRedirect();
      };

      const schedule = () => {
        if (!active || POLLING_OWNER !== token) {
          return;
        }
        if (timedOut()) {
          end();
          return;
        }
        POLLING_ATTEMPT = attempt;
        schedulePoll(poll, startedAt);
        attempt = POLLING_ATTEMPT;
      };

      const poll = () => {
        if (!active) {
          return;
        }
        if (timedOut()) {
          end();
          return;
        }
        // Takes over a backoff reset done by a visibilitychange
        attempt = POLLING_ATTEMPT;
        const options = {
          // Retries of network errors are the chain's job, at the backoff pace
          serviceRetries: 0,
          redirectPollToken: token,
          // Make sure a PENDING answer is reported to us even when the pending view was shown before
          hasReturnedFirstPending: false,
          onSuccess: (data: AuthorizationSuccessResponse | TokenizationSuccessResponse) => {
            markAnswered();
            if (!active) {
              return;
            }
            if (isStillOnStep(baseline, data)) {
              schedule();
              return;
            }
            leave();
          },
          onError: () => {
            markAnswered();
            leave();
          },
          onFailure: () => {
            markAnswered();
            leave();
          },
          onNetworkFailure: () => schedule(),
        };
        if (baseline.redirectKey && !answered) {
          APIImpl.getCurrentStepWithRedirectReport(buildRedirectSuccessReport(baseline.redirectKey), options);
        } else {
          APIImpl.getCurrentStep(options);
        }
        ownGeneration = POLLING_GENERATION;
      };

      POLLING_CANCELLED = false;
      POLLING_ATTEMPT = 0;
      POLLING_OWNER = token;
      REDIRECT_POLL_STOP = stop;
      schedule();
      return stop;
    }

    /**
     * Polls the payment once, at once, to learn whether it left the redirect step (used when the redirect tab was
     * closed). Uses the same stop rule as pollRedirect. Calls exactly one callback: onLeft when the payment left the step or an answer is a validation or api
     * error (the caller reloads the step, which shows the real outcome), onUnchanged when it is still on the step or
     * the request failed on the network (status 0, 409, 429, 5xx) or the answer cannot be interpreted. Stops a
     * running redirect poll chain first.
     * Returns cancel(), which drops the answer and leaves a newer request alone.
     */
    public static checkRedirectOnce(
      baseline: RedirectBaseline,
      callbacks: { onLeft: () => void, onUnchanged: () => void },
    ): () => void {
      if (REDIRECT_POLL_STOP) {
        REDIRECT_POLL_STOP();
      }

      const token = ++REDIRECT_POLL_TOKEN;
      let active = true;
      // Generation of this request: cancel() only bumps it while it is still current
      let ownGeneration = -1;

      const cancel = () => {
        if (!active) {
          return;
        }
        active = false;
        if (POLLING_OWNER === token) {
          if (POLLING_TIMEOUT_ID) {
            window.clearTimeout(POLLING_TIMEOUT_ID);
            POLLING_TIMEOUT_ID = null;
          }
          POLLING_NEXT = null;
          // Invalidates the in-flight request, unless a newer one took over
          if (ownGeneration !== -1 && POLLING_GENERATION === ownGeneration) {
            POLLING_GENERATION++;
          }
          INITIAL_MAX_RETRIES = 0;
          POLLING_OWNER = null;
          POLLING_RESET_PENDING = false;
        }
      };

      const finish = (left: boolean) => {
        if (!active) {
          return;
        }
        active = false;
        if (left) {
          // Also kills the pending-poll continuation inside makeRequest when the answer was PENDING
          APIImpl.cancelPolling();
          callbacks.onLeft();
        } else {
          if (POLLING_OWNER === token) {
            POLLING_OWNER = null;
            POLLING_RESET_PENDING = false;
          }
          callbacks.onUnchanged();
        }
      };

      POLLING_CANCELLED = false;
      POLLING_ATTEMPT = 0;
      POLLING_OWNER = token;
      REDIRECT_POLL_STOP = cancel;
      APIImpl.getCurrentStep({
        serviceRetries: 0,
        redirectPollToken: token,
        hasReturnedFirstPending: false,
        onSuccess: (data) => finish(!isStillOnStep(baseline, data)),
        onError: () => finish(true),
        onFailure: () => finish(true),
        onNetworkFailure: () => finish(false),
      });
      ownGeneration = POLLING_GENERATION;
      return cancel;
    }

    /** Restarts the backoff and runs the scheduled poll at once (called when the page becomes visible). */
    public static resetPollingBackoff(): void {
      if (POLLING_CANCELLED) {
        return;
      }
      if (!POLLING_TIMEOUT_ID || !POLLING_NEXT) {
        // A redirect poll request is in flight: its next scheduled poll runs at once
        if (POLLING_OWNER !== null) {
          POLLING_RESET_PENDING = true;
        }
        return;
      }

      const next = POLLING_NEXT;
      window.clearTimeout(POLLING_TIMEOUT_ID);
      POLLING_TIMEOUT_ID = null;
      POLLING_NEXT = null;
      POLLING_ATTEMPT = 0;
      next();
    }

    public static addPaymentFields = <T>(result: T, response: any): T => {
      if ('invoice' in response && 'payment_method' in response) {
        (result as any).invoice = response.invoice;
        (result as any).payment_method = response.payment_method;
      }

      if (response && response.customer_token) {
        (result as any).customer_token = response.customer_token;
      }

      if (response && response.customer) {
        (result as any).customer = response.customer;
      }

      return result
    }
  }
}
