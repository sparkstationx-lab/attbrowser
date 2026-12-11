export interface ControlElement {
  tag: "input" | "select" | "textarea" | "button" | "a" | "span" | "div";
  role?: string | null;
  type?: string | null;
  disabled?: boolean;
  ariaDisabled?: boolean;
  className?: string;
  inHeader?: boolean;
  visible?: boolean;
  name?: string | null;
  id?: string | null;
  autocomplete?: string | null;
  placeholder?: string | null;
  text?: string;
  value?: string;
  ariaLabel?: string | null;
  title?: string | null;
  dataTestId?: string | null;
  options?: Array<{ label: string; value: string }>;
  eventsFired?: string[];
}

export interface FrameScope {
  kind: "page" | "frame";
  id: string;
  url: string;
  closed?: boolean;
  elements: ControlElement[];
}

export interface PageScope extends FrameScope {
  kind: "page";
  frames: FrameScope[];
}

export interface BrowserContextModel {
  pages: PageScope[];
}

export type AnyScope = PageScope | FrameScope;

export interface ControlDump {
  tag: string;
  role: string | null;
  type: string | null;
  disabled: boolean;
  name: string | null;
  id: string | null;
  autocomplete: string | null;
  placeholder: string | null;
  text: string;
  ariaLabel: string | null;
  dataTestId: string | null;
}

export interface ScreenDumpResult {
  label: string;
  pages: Array<{
    pageIndex: number;
    url: string;
    frames: Array<{
      frameIndex: number;
      url: string;
      controls: ControlDump[];
    }>;
  }>;
}

export interface ActionButtonPatterns {
  exact: RegExp;
  loose: RegExp;
}

export interface WorkflowConfig {
  url: string;
  email: string;
  password: string;
  accountHolder: string;
  iban: string;
  country: string;
  fullName: string;
  street1: string;
  postalCode: string;
  city: string;
  phone: string;
  workers: number;
}

export interface StepLog {
  workerId: number;
  step: string;
  status: "ok" | "skipped" | "error";
  detail: string;
  scopeId?: string;
  timestamp: string;
}

export interface WorkflowRunResult {
  runId: string;
  startedAt: string;
  finishedAt: string;
  workers: number;
  status: "completed" | "failed";
  logs: StepLog[];
  dumps: ScreenDumpResult[];
}

/**
 * Collect active pages and frames, placing `preferredScope` first if still valid.
 * Port of Python `all_scopes(context, primary_page, preferred_scope=None)`.
 */
export function allScopes(
  context: BrowserContextModel,
  primaryPage: PageScope,
  preferredScope: AnyScope | null = null
): AnyScope[] {
  const scopes: AnyScope[] = [];
  if (preferredScope !== null && !preferredScope.closed) {
    scopes.push(preferredScope);
  }

  const pages = [
    primaryPage,
    ...context.pages.filter((p) => p.id !== primaryPage.id),
  ];

  for (const pg of pages) {
    if (pg.closed) continue;
    if (!scopes.includes(pg)) {
      scopes.push(pg);
    }
    for (const frame of pg.frames) {
      if (!frame.closed && !scopes.includes(frame)) {
        scopes.push(frame);
      }
    }
  }

  return scopes;
}

function isVisible(el: ControlElement): boolean {
  return el.visible !== false;
}

function isDisabled(el: ControlElement): boolean {
  return Boolean(
    el.disabled ||
      el.ariaDisabled ||
      (el.className && el.className.includes("disabled"))
  );
}

/**
 * Inspect visible interactive controls across pages and frames.
 * Port of Python `dump_screen_state(context, primary_page, label="")`.
 */
export function dumpScreenState(
  context: BrowserContextModel,
  primaryPage: PageScope,
  label = ""
): ScreenDumpResult {
  const pages = [
    primaryPage,
    ...context.pages.filter((p) => p.id !== primaryPage.id),
  ];

  const dumpedPages: ScreenDumpResult["pages"] = [];

  pages.forEach((pg, pageIndex) => {
    if (pg.closed) return;
    const framesToInspect: FrameScope[] = [pg, ...pg.frames];
    const dumpedFrames: ScreenDumpResult["pages"][number]["frames"] = [];

    framesToInspect.forEach((frame, frameIndex) => {
      if (frame.closed) return;
      const controls: ControlDump[] = frame.elements
        .filter((el) => {
          if (!isVisible(el)) return false;
          return (
            el.tag === "input" ||
            el.tag === "select" ||
            el.tag === "textarea" ||
            el.tag === "button" ||
            el.role === "button"
          );
        })
        .slice(0, 60)
        .map((e) => ({
          tag: e.tag.toUpperCase(),
          role: e.role ?? null,
          type: e.type ?? null,
          disabled: isDisabled(e),
          name: e.name ?? null,
          id: e.id ?? null,
          autocomplete: e.autocomplete ?? null,
          placeholder: e.placeholder ?? null,
          text: (e.text || e.value || "").trim().slice(0, 50),
          ariaLabel: e.ariaLabel ?? null,
          dataTestId: e.dataTestId ?? null,
        }));

      if (controls.length > 0) {
        dumpedFrames.push({
          frameIndex,
          url: frame.url,
          controls,
        });
      }
    });

    dumpedPages.push({
      pageIndex,
      url: pg.url,
      frames: dumpedFrames,
    });
  });

  return { label, pages: dumpedPages };
}

/**
 * Locate 'Add a bank account' trigger across pages and iframes.
 * Port of Python `find_bank_account_trigger(scopes, timeout_per_attempt=250)`.
 */
export function findBankAccountTrigger(
  scopes: AnyScope[]
): { scope: AnyScope; element: ControlElement } | null {
  const textRe = /add\s+a\s+bank\s+account/i;
  for (const scope of scopes) {
    for (const el of scope.elements) {
      if (!isVisible(el)) continue;
      if (
        el.dataTestId === "creatable-sleeve-BankAccount-text" ||
        (el.dataTestId && /BankAccount/i.test(el.dataTestId)) ||
        (el.text && textRe.test(el.text))
      ) {
        return { scope, element: el };
      }
    }
  }
  return null;
}

export type ElementMatcher = (el: ControlElement) => boolean;

/**
 * Pick a visible dropdown option matching any value in `values`.
 * Port of Python `_select_custom_option(scope, values)`.
 */
export function selectCustomOption(
  scope: AnyScope,
  values: string | string[]
): boolean {
  const candidates = Array.isArray(values) ? values : [values];
  for (const val of candidates) {
    const escaped = val.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exactRegex = new RegExp(`^\\s*${escaped}\\s*$`, "i");
    const looseRegex = new RegExp(escaped, "i");

    const matches = scope.elements.filter((el) => {
      if (!isVisible(el)) return false;
      const text = (el.text || el.ariaLabel || "").trim();
      if (el.role === "option") return looseRegex.test(text);
      return exactRegex.test(text);
    });

    if (matches.length > 0) {
      matches[0].eventsFired = [...(matches[0].eventsFired ?? []), "click"];
      return true;
    }
  }
  return false;
}

function isEditable(el: ControlElement): boolean {
  if (el.tag === "textarea" || el.tag === "select") return true;
  if (el.tag !== "input") return false;
  const nonEditableTypes = new Set([
    "hidden",
    "checkbox",
    "radio",
    "submit",
    "button",
  ]);
  return !nonEditableTypes.has((el.type || "text").toLowerCase());
}

/**
 * Fill an input, select an option, or pick a dropdown choice on the first valid match.
 * Port of Python `fill_in_scopes(...)`.
 */
export function fillInScopes(
  scopes: AnyScope[],
  matchers: ElementMatcher[],
  value: string,
  options?: {
    blurAfter?: boolean;
    fallbackValues?: string[];
    fieldLabel?: string;
  }
): { scope: AnyScope; element: ControlElement; detail: string } | null {
  const candidates = [value, ...(options?.fallbackValues ?? [])];
  const fieldLabel = options?.fieldLabel ?? "field";

  for (const scope of scopes) {
    for (const matches of matchers) {
      const target = scope.elements.find((el) => isVisible(el) && matches(el));
      if (!target) continue;

      const cls = target.className ?? "";
      const ariaLabel = target.ariaLabel ?? "";
      if (
        target.inHeader ||
        cls.includes("nav-flyout") ||
        /change\s+language\s+or\s+country/i.test(ariaLabel)
      ) {
        continue;
      }

      if (target.tag === "select") {
        for (const cand of candidates) {
          const opt = target.options?.find(
            (o) =>
              o.label.toLowerCase() === cand.toLowerCase() ||
              o.value.toLowerCase() === cand.toLowerCase()
          );
          if (opt) {
            target.value = opt.value;
            target.eventsFired = [...(target.eventsFired ?? []), "change"];
            return {
              scope,
              element: target,
              detail: `[${fieldLabel}] selected '${cand}' via <select> name=${target.name ?? ""}`,
            };
          }
        }
        continue;
      }

      if (!isEditable(target)) {
        const role = (target.role || "").toLowerCase();
        if (
          role === "button" ||
          role === "combobox" ||
          role === "listbox" ||
          target.tag === "button"
        ) {
          target.eventsFired = [...(target.eventsFired ?? []), "click"];
          if (selectCustomOption(scope, candidates)) {
            return {
              scope,
              element: target,
              detail: `[${fieldLabel}] picked custom option for ${JSON.stringify(candidates)}`,
            };
          }
        }
        continue;
      }

      target.value = value;
      target.eventsFired = [
        ...(target.eventsFired ?? []),
        "input",
        "change",
        ...(options?.blurAfter ? ["blur"] : []),
      ];
      return {
        scope,
        element: target,
        detail: `[${fieldLabel}] filled into <${target.tag}> name=${target.name ?? ""} id=${target.id ?? ""}`,
      };
    }
  }

  return null;
}

/**
 * Poll across scopes until a matching control appears and gets filled.
 * Port of Python `fill_with_retry(...)`.
 */
export function fillWithRetry(
  context: BrowserContextModel,
  activePage: PageScope,
  matchers: ElementMatcher[],
  value: string,
  options?: {
    preferredScope?: AnyScope | null;
    attempts?: number;
    blurAfter?: boolean;
    fallbackValues?: string[];
    fieldLabel?: string;
  }
): { scope: AnyScope; element: ControlElement; detail: string } | null {
  const attempts = options?.attempts ?? 12;
  for (let i = 0; i < attempts; i++) {
    const scopes = allScopes(
      context,
      activePage,
      options?.preferredScope ?? null
    );
    const result = fillInScopes(scopes, matchers, value, options);
    if (result) {
      return result;
    }
  }
  return null;
}

/**
 * Find and click a visible, enabled button matching `patterns` across scopes.
 * Port of Python `click_action_button(...)`.
 */
export function clickActionButton(
  context: BrowserContextModel,
  activePage: PageScope,
  patterns: ActionButtonPatterns,
  preferredScope: AnyScope | null = null,
  maxAttempts = 12
): { scope: AnyScope; element: ControlElement; attempt: number } | null {
  const allowedTags = new Set(["button", "input", "a", "span", "div"]);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const scopes = allScopes(context, activePage, preferredScope);
    for (const scope of scopes) {
      for (const el of scope.elements) {
        if (!allowedTags.has(el.tag)) continue;
        if (
          el.tag === "input" &&
          el.type !== "submit" &&
          el.type !== "button"
        ) {
          continue;
        }
        if (
          (el.tag === "span" || el.tag === "div") &&
          el.role !== "button"
        ) {
          continue;
        }
        if (!isVisible(el) || isDisabled(el)) continue;

        const label = [
          el.text || "",
          el.value || "",
          el.ariaLabel || "",
          el.title || "",
        ]
          .join(" ")
          .trim()
          .replace(/\s+/g, " ");

        if (patterns.exact.test(label) || patterns.loose.test(label)) {
          el.eventsFired = [...(el.eventsFired ?? []), "click"];
          return { scope, element: el, attempt };
        }
      }
    }
  }

  return null;
}

/**
 * Builds an in-memory multi-page + iframe browser context representing the
 * checkout / payment-method / billing-address stages from automate.py.
 */
export function createSimulatedBrowserContext(
  targetUrl: string
): BrowserContextModel {
  const bankIframe: FrameScope = {
    kind: "frame",
    id: "frame-bank-payment",
    url: `${targetUrl.replace(/\/$/, "")}/payments/iban-iframe`,
    elements: [
      {
        tag: "button",
        role: "button",
        dataTestId: "creatable-sleeve-BankAccount-text",
        text: "Add a bank account",
      },
      {
        tag: "input",
        type: "text",
        name: "accountHolderName",
        id: "holder-name-input",
        dataTestId: "holderName",
        placeholder: "Account holder",
        ariaLabel: "Account holder name",
      },
      {
        tag: "input",
        type: "text",
        name: "iban",
        id: "iban-input",
        dataTestId: "ibanInput",
        placeholder: "IBAN",
        ariaLabel: "IBAN",
      },
      {
        tag: "button",
        type: "submit",
        text: "Add your bank account",
      },
      {
        tag: "select",
        name: "countryCode",
        id: "billing-country",
        autocomplete: "country",
        ariaLabel: "Country",
        options: [
          { label: "Switzerland", value: "CH" },
          { label: "Germany", value: "DE" },
          { label: "Austria", value: "AT" },
        ],
      },
      {
        tag: "input",
        type: "text",
        name: "fullName",
        id: "billing-fullname",
        autocomplete: "name",
        ariaLabel: "Full name",
      },
      {
        tag: "input",
        type: "text",
        name: "addressLine1",
        id: "billing-line1",
        autocomplete: "address-line1",
        ariaLabel: "Address line 1",
      },
      {
        tag: "input",
        type: "text",
        name: "postalCode",
        id: "billing-postal",
        autocomplete: "postal-code",
        ariaLabel: "Postal code",
      },
      {
        tag: "input",
        type: "text",
        name: "city",
        id: "billing-city",
        autocomplete: "address-level2",
        ariaLabel: "City",
      },
      {
        tag: "input",
        type: "tel",
        name: "phoneNumber",
        id: "billing-phone",
        autocomplete: "tel",
        ariaLabel: "Phone number",
      },
      {
        tag: "button",
        type: "submit",
        text: "Use this address",
      },
    ],
  };

  const mainPage: PageScope = {
    kind: "page",
    id: "page-primary",
    url: targetUrl,
    elements: [
      {
        tag: "input",
        type: "text",
        inHeader: true,
        ariaLabel: "Change language or country",
        className: "nav-flyout-trigger",
      },
      { tag: "a", text: "Sign in" },
      { tag: "input", type: "email", name: "email", id: "ap_email" },
      { tag: "input", type: "password", name: "password", id: "ap_password" },
      { tag: "a", text: "Shopping" },
      { tag: "span", text: "Buy it again" },
      {
        tag: "input",
        type: "submit",
        ariaLabel: "Proceed to checkout",
        id: "stripe-cta-announce",
        value: "Continue",
      },
    ],
    frames: [bankIframe],
  };

  return { pages: [mainPage] };
}

function maskValue(val: string, keepChars = 2): string {
  if (!val) return "(empty)";
  if (val.length <= keepChars) return "*".repeat(val.length);
  return `${val.slice(0, keepChars)}${"*".repeat(Math.min(8, val.length - keepChars))}`;
}

/**
 * Executes the migrated automation workflow across N concurrent workers
 * using the in-memory browser context model.
 */
export async function runAutomationWorkflow(
  config: WorkflowConfig
): Promise<WorkflowRunResult> {
  const runId = `run_${Date.now().toString(36)}`;
  const startedAt = new Date().toISOString();
  const workerCount = Math.max(1, Math.min(5, Math.floor(config.workers || 1)));
  const logs: StepLog[] = [];
  const dumps: ScreenDumpResult[] = [];

  const runWorker = async (workerId: number) => {
    const pushLog = (
      step: string,
      status: StepLog["status"],
      detail: string,
      scopeId?: string
    ) => {
      logs.push({
        workerId,
        step,
        status,
        detail,
        scopeId,
        timestamp: new Date().toISOString(),
      });
    };

    const workerUrl = `${config.url}${config.url.includes("?") ? "&" : "?"}worker=${workerId}`;
    const context = createSimulatedBrowserContext(workerUrl);
    const activePage = context.pages[0];

    pushLog("navigate", "ok", `Opened ${workerUrl}`, activePage.id);

    // Step 1: Sign-in
    const signInRes = clickActionButton(
      context,
      activePage,
      { exact: /^sign in$/i, loose: /sign in/i },
      activePage
    );
    if (!signInRes) {
      pushLog("sign_in_link", "error", "Sign-in control not found");
      throw new Error("Sign-in control not found");
    }
    pushLog("sign_in_link", "ok", "Clicked Sign in link", signInRes.scope.id);

    const emailRes = fillWithRetry(
      context,
      activePage,
      [(el) => el.name === "email" || el.type === "email"],
      config.email,
      { fieldLabel: "email" }
    );
    if (!emailRes) {
      pushLog("fill_email", "error", "Email input not found");
      throw new Error("Email input not found");
    }
    pushLog(
      "fill_email",
      "ok",
      `Filled email (${maskValue(config.email, 3)})`,
      emailRes.scope.id
    );

    const passRes = fillWithRetry(
      context,
      activePage,
      [(el) => el.name === "password" || el.type === "password"],
      config.password,
      { fieldLabel: "password" }
    );
    if (!passRes) {
      pushLog("fill_password", "error", "Password input not found");
      throw new Error("Password input not found");
    }
    pushLog("fill_password", "ok", "Filled password (masked)", passRes.scope.id);

    // Step 2: Shopping / Buy it again / CTA
    const shoppingClick = clickActionButton(
      context,
      activePage,
      { exact: /^shopping$/i, loose: /shopping/i },
      activePage
    );
    if (shoppingClick) {
      pushLog("shopping", "ok", "Clicked Shopping", shoppingClick.scope.id);
    }

    const ctaClick = clickActionButton(
      context,
      activePage,
      { exact: /^continue$/i, loose: /proceed to checkout|continue/i },
      activePage
    );
    if (ctaClick) {
      pushLog("cta", "ok", "Clicked checkout CTA", ctaClick.scope.id);
    }

    // Step 3: Find "Add a bank account" across pages & iframes
    const scopes = allScopes(context, activePage);
    const bankTrigger = findBankAccountTrigger(scopes);
    if (!bankTrigger) {
      dumps.push(dumpScreenState(context, activePage, "no_bank_trigger"));
      pushLog(
        "bank_trigger",
        "error",
        "Could not find 'Add a bank account' across pages or iframes"
      );
      throw new Error("Could not find 'Add a bank account'");
    }
    bankTrigger.element.eventsFired = [
      ...(bankTrigger.element.eventsFired ?? []),
      "click",
    ];
    pushLog(
      "bank_trigger",
      "ok",
      "Located and clicked 'Add a bank account'",
      bankTrigger.scope.id
    );

    const bankScope = bankTrigger.scope;

    // Step 4: Holder name & IBAN
    const holderRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          /holder|accountName/i.test(el.dataTestId ?? "") ||
          /holder/i.test(el.name ?? "") ||
          /holder/i.test(el.id ?? ""),
        (el) => /account\s*holder|holder\s*name/i.test(el.ariaLabel ?? ""),
      ],
      config.accountHolder,
      { preferredScope: bankScope, blurAfter: true, fieldLabel: "account_holder" }
    );

    const ibanRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          /iban/i.test(el.dataTestId ?? "") ||
          /iban/i.test(el.name ?? "") ||
          /iban/i.test(el.id ?? "") ||
          /iban/i.test(el.ariaLabel ?? ""),
      ],
      config.iban,
      {
        preferredScope: holderRes?.scope ?? bankScope,
        blurAfter: true,
        fieldLabel: "iban",
      }
    );

    if (!holderRes || !ibanRes) {
      dumps.push(
        dumpScreenState(context, activePage, "missing_holder_or_iban")
      );
      pushLog("bank_fields", "error", "Failed to fill holder name or IBAN");
      throw new Error("Failed to fill bank account holder name or IBAN.");
    }
    pushLog("fill_holder", "ok", holderRes.detail, holderRes.scope.id);
    pushLog(
      "fill_iban",
      "ok",
      `[iban] filled ${maskValue(config.iban, 4)}`,
      ibanRes.scope.id
    );

    const bankContinue = clickActionButton(
      context,
      activePage,
      {
        exact:
          /^(add|add\s+(your\s+)?bank\s+account|continue|weiter|next|submit|save)$/i,
        loose:
          /(add\s+(your\s+)?bank\s+account|add\s+bank|continue|weiter|save\s+and\s+continue)/i,
      },
      ibanRes.scope
    );
    if (!bankContinue) {
      dumps.push(dumpScreenState(context, activePage, "no_bank_continue"));
      pushLog("bank_continue", "error", "Could not click Add/Continue");
      throw new Error("Failed to click Add/Continue after IBAN.");
    }
    pushLog(
      "bank_continue",
      "ok",
      `Clicked '${bankContinue.element.text}'`,
      bankContinue.scope.id
    );

    // Step 5: Billing address fields
    const countryRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          el.autocomplete === "country" ||
          /country/i.test(el.name ?? "") ||
          /country/i.test(el.id ?? ""),
      ],
      config.country,
      {
        preferredScope: ibanRes.scope,
        fallbackValues: ["Schweiz", "CH"],
        fieldLabel: "country",
      }
    );
    if (countryRes) {
      pushLog("fill_country", "ok", countryRes.detail, countryRes.scope.id);
    }

    const addrScope = countryRes?.scope ?? ibanRes.scope;

    const nameRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          el.autocomplete === "name" || /fullName|recipient/i.test(el.name ?? ""),
      ],
      config.fullName,
      { preferredScope: addrScope, blurAfter: true, fieldLabel: "name" }
    );
    if (nameRes) pushLog("fill_name", "ok", nameRes.detail, nameRes.scope.id);

    const streetRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          el.autocomplete === "address-line1" ||
          /line1|address1|streetAddress/i.test(el.name ?? ""),
      ],
      config.street1,
      {
        preferredScope: nameRes?.scope ?? addrScope,
        blurAfter: true,
        fieldLabel: "street1",
      }
    );
    if (streetRes)
      pushLog("fill_street1", "ok", streetRes.detail, streetRes.scope.id);

    const postalRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          el.autocomplete === "postal-code" ||
          /postal|zip|plz/i.test(el.name ?? ""),
      ],
      config.postalCode,
      {
        preferredScope: streetRes?.scope ?? addrScope,
        blurAfter: true,
        fieldLabel: "postal",
      }
    );
    if (postalRes)
      pushLog("fill_postal", "ok", postalRes.detail, postalRes.scope.id);

    const cityRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          el.autocomplete === "address-level2" ||
          /city|town|ort|stadt/i.test(el.name ?? ""),
      ],
      config.city,
      {
        preferredScope: postalRes?.scope ?? addrScope,
        blurAfter: true,
        fieldLabel: "city",
      }
    );
    if (cityRes) pushLog("fill_city", "ok", cityRes.detail, cityRes.scope.id);

    const phoneRes = fillWithRetry(
      context,
      activePage,
      [
        (el) =>
          el.autocomplete === "tel" ||
          el.type === "tel" ||
          /phone|telefon/i.test(el.name ?? ""),
      ],
      config.phone,
      {
        preferredScope: cityRes?.scope ?? addrScope,
        blurAfter: true,
        fieldLabel: "phone",
      }
    );
    if (phoneRes)
      pushLog("fill_phone", "ok", phoneRes.detail, phoneRes.scope.id);

    dumps.push(dumpScreenState(context, activePage, "before_final_continue"));

    const finalClick = clickActionButton(
      context,
      activePage,
      {
        exact:
          /^(continue|weiter|add|add\s+(your\s+)?bank\s+account|use\s+this\s+address|save\s+address|submit|save|next|done)$/i,
        loose:
          /(continue|weiter|use\s+this\s+address|save\s+address|add\s+address|add\s+bank|submit|save)/i,
      },
      null
    );
    if (finalClick) {
      pushLog(
        "final_continue",
        "ok",
        `Clicked '${finalClick.element.text}'`,
        finalClick.scope.id
      );
    } else {
      pushLog(
        "final_continue",
        "skipped",
        "Continue button not clicked; fallback Enter on last input"
      );
    }
  };

  let status: "completed" | "failed" = "completed";
  try {
    await Promise.all(
      Array.from({ length: workerCount }, (_, idx) => runWorker(idx))
    );
  } catch {
    status = "failed";
  }

  return {
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    workers: workerCount,
    status,
    logs,
    dumps,
  };
}
