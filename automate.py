import re
import threading
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
from playwright.sync_api import sync_playwright


def all_scopes(context, primary_page, preferred_scope=None):
    """Collect active pages and frames, placing `preferred_scope` first if still valid."""
    scopes = []
    if preferred_scope is not None:
        scopes.append(preferred_scope)

    try:
        pages = [primary_page] + [p for p in context.pages if p != primary_page]
    except PlaywrightError:
        return scopes

    for pg in pages:
        try:
            if not pg.is_closed():
                if pg not in scopes:
                    scopes.append(pg)
                for frame in pg.frames:
                    if frame not in scopes:
                        scopes.append(frame)
        except PlaywrightError:
            continue
    return scopes


def dump_screen_state(context, primary_page, label=""):
    """Print URLs and visible interactive controls or inputs to diagnose selectors."""
    try:
        pages = [primary_page] + [p for p in context.pages if p != primary_page]
    except PlaywrightError:
        print(f"[Dump {label} skipped: browser/context already closed]")
        return

    print(f"=== SCREEN DUMP {label} ===")
    for p_idx, pg in enumerate(pages):
        try:
            if pg.is_closed():
                continue
            print(f"[Page {p_idx}] URL: {pg.url}")
            for f_idx, frame in enumerate(pg.frames):
                try:
                    inputs = frame.locator(
                        "input:visible, select:visible, textarea:visible, button:visible, [role='button']:visible"
                    ).evaluate_all(
                        """els => els.slice(0, 60).map(e => ({
                            tag: e.tagName,
                            role: e.getAttribute('role'),
                            type: e.type || null,
                            disabled: Boolean(
                                e.disabled ||
                                e.getAttribute('aria-disabled') === 'true' ||
                                (e.className && e.className.toString().includes('disabled'))
                            ),
                            name: e.name || null,
                            id: e.id || null,
                            autocomplete: e.autocomplete || e.getAttribute('autocomplete') || null,
                            placeholder: e.placeholder || null,
                            text: (e.innerText || e.value || '').trim().slice(0, 50),
                            ariaLabel: e.getAttribute('aria-label'),
                            dataTestId: e.getAttribute('data-testid')
                        }))"""
                    )
                    if inputs:
                        print(f"  [Frame {f_idx}] ({frame.url}) controls: {inputs}")
                except Exception as exc:
                    print(f"  [Frame {f_idx}] inspect error: {exc}")
        except PlaywrightError:
            continue


def find_bank_account_trigger(scopes, timeout_per_attempt=250):
    """Locate 'Add a bank account' via combined selector across pages and iframes."""
    for scope in scopes:
        try:
            target = (
                scope.locator(
                    "[data-testid='creatable-sleeve-BankAccount-text'], [data-testid*='BankAccount' i]"
                )
                .or_(scope.get_by_text(re.compile(r"add\s+a\s+bank\s+account", re.I)))
                .first
            )
            target.wait_for(state="visible", timeout=timeout_per_attempt)
            return scope, target
        except (PlaywrightTimeoutError, PlaywrightError):
            continue
    return None, None


def _select_custom_option(scope, values):
    """Click a visible dropdown option matching any value in `values`."""
    if isinstance(values, str):
        values = [values]

    for val in values:
        exact_regex = re.compile(rf"^\s*{re.escape(val)}\s*$", re.I)
        loose_regex = re.compile(re.escape(val), re.I)
        option = scope.get_by_role("option", name=loose_regex).or_(
            scope.locator("li, [role='option'], a, button, div").filter(has_text=exact_regex)
        )
        count = min(option.count(), 30)
        for idx in range(count):
            item = option.nth(idx)
            try:
                if item.is_visible():
                    item.scroll_into_view_if_needed(timeout=800)
                    item.click(timeout=1500)
                    return True
            except Exception:
                continue
    return False


def fill_in_scopes(
    scopes,
    locator_factories,
    value,
    timeout_per_attempt=150,
    blur_after=False,
    fallback_values=None,
    field_label="field",
):
    """Fill an input, select an option, or pick a dropdown choice on the first valid match."""
    candidates = [value] + (fallback_values or [])
    for scope in scopes:
        for make_loc in locator_factories:
            try:
                loc = make_loc(scope)
                target = loc.first
                if not target.is_visible():
                    target.wait_for(state="visible", timeout=timeout_per_attempt)

                meta = target.evaluate(
                    """el => ({
                        tag: el.tagName.toLowerCase(),
                        type: (el.type || '').toLowerCase(),
                        role: (el.getAttribute('role') || '').toLowerCase(),
                        name: el.name || '',
                        id: el.id || '',
                        autocomplete: (el.autocomplete || el.getAttribute('autocomplete') || '').toLowerCase(),
                        ariaLabel: (el.getAttribute('aria-label') || ''),
                        cls: (el.className || '').toString(),
                        inHeader: Boolean(el.closest('header, nav, #navbar, #nav-belt, .nav-header')),
                        editable: el.matches('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"]')
                    })"""
                )

                if (
                    meta["inHeader"]
                    or "nav-flyout" in meta["cls"]
                    or re.search(r"change\s+language\s+or\s+country", meta["ariaLabel"], re.I)
                ):
                    continue

                if meta["tag"] == "select":
                    for cand in candidates:
                        try:
                            target.select_option(label=cand, timeout=1000)
                            target.dispatch_event("change")
                            print(f"[{field_label}] selected '{cand}' via <select> name={meta['name']!r} id={meta['id']!r}")
                            return scope
                        except Exception:
                            try:
                                target.select_option(value=cand, timeout=1000)
                                target.dispatch_event("change")
                                print(f"[{field_label}] selected value '{cand}' via <select> name={meta['name']!r} id={meta['id']!r}")
                                return scope
                            except Exception:
                                continue
                    continue

                if not meta["editable"]:
                    if meta["role"] in ("button", "combobox", "listbox") or meta["tag"] == "button":
                        target.click(timeout=1000)
                        scope.page.wait_for_timeout(250)
                        if _select_custom_option(scope, candidates):
                            print(f"[{field_label}] picked custom option for {candidates}")
                            return scope
                    continue

                target.fill(value, timeout=1000)
                target.dispatch_event("input")
                target.dispatch_event("change")
                if blur_after:
                    target.evaluate("el => el.blur()")
                print(
                    f"[{field_label}] filled {value!r} into <{meta['tag']}> "
                    f"name={meta['name']!r} id={meta['id']!r} autocomplete={meta['autocomplete']!r}"
                )
                return scope
            except (PlaywrightTimeoutError, PlaywrightError):
                continue
    return None


def fill_with_retry(
    context,
    active_page,
    locator_factories,
    value,
    preferred_scope=None,
    attempts=12,
    poll_ms=250,
    blur_after=False,
    fallback_values=None,
    field_label="field",
):
    """Poll across scopes until a matching control appears and gets filled."""
    for _ in range(attempts):
        scopes = all_scopes(context, active_page, preferred_scope=preferred_scope)
        matched_scope = fill_in_scopes(
            scopes,
            locator_factories,
            value,
            timeout_per_attempt=120,
            blur_after=blur_after,
            fallback_values=fallback_values,
            field_label=field_label,
        )
        if matched_scope is not None:
            return matched_scope
        active_page.wait_for_timeout(poll_ms)
    return None


def click_action_button(
    context,
    active_page,
    patterns,
    preferred_scope=None,
    max_attempts=12,
    poll_ms=250,
):
    """Find and click a visible, enabled button matching `patterns` across scopes."""
    selector = (
        'button, input[type="submit"], input[type="button"], '
        '[role="button"], a, span[role="button"], div[role="button"]'
    )
    for attempt in range(1, max_attempts + 1):
        scopes = all_scopes(context, active_page, preferred_scope=preferred_scope)
        for scope in scopes:
            try:
                matched_index = scope.evaluate(
                    """([exactSrc, looseSrc, sel]) => {
                        const exactRe = new RegExp(exactSrc, 'i');
                        const looseRe = new RegExp(looseSrc, 'i');
                        const nodes = Array.from(document.querySelectorAll(sel));
                        for (let i = 0; i < nodes.length; i++) {
                            const el = nodes[i];
                            const rect = el.getBoundingClientRect();
                            const style = window.getComputedStyle(el);
                            const visible = (
                                rect.width > 0 &&
                                rect.height > 0 &&
                                style.visibility !== 'hidden' &&
                                style.display !== 'none' &&
                                style.opacity !== '0'
                            );
                            if (!visible) continue;
                            const disabled = Boolean(
                                el.disabled ||
                                el.getAttribute('aria-disabled') === 'true' ||
                                el.classList.contains('disabled')
                            );
                            if (disabled) continue;
                            const label = [
                                el.innerText || '',
                                el.textContent || '',
                                el.value || '',
                                el.getAttribute('aria-label') || '',
                                el.getAttribute('title') || ''
                            ].join(' ').trim().replace(/\\s+/g, ' ');
                            if (exactRe.test(label) || looseRe.test(label)) {
                                return i;
                            }
                        }
                        return -1;
                    }""",
                    [patterns["exact"], patterns["loose"], selector],
                )
                if matched_index >= 0:
                    btn = scope.locator(selector).nth(matched_index)
                    try:
                        btn.scroll_into_view_if_needed(timeout=1000)
                        btn.click(timeout=2500)
                    except Exception:
                        btn.click(force=True, timeout=2500)
                    print(f"[Attempt {attempt}] Clicked action button.")
                    return True
            except PlaywrightError:
                continue

        active_page.wait_for_timeout(poll_ms)

    return False


def open_page(url: str, email: str, password: str):
    playwright = sync_playwright().start()
    browser = None
    try:
        browser = playwright.chromium.launch(headless=False)
        context = browser.new_context()
        page = context.new_page()
        page.set_default_timeout(15000)

        page.goto(url, wait_until="domcontentloaded")

        # Sign-in step
        sign_in = page.get_by_role("link", name=re.compile(r"sign in", re.I)).or_(
            page.locator("text=/sign in/i")
        )
        sign_in.first.wait_for(state="visible")
        sign_in.first.click()

        email_input = page.locator("input[name='email'], input[type='email']").first
        email_input.wait_for(state="visible")
        email_input.fill(email)
        email_input.press("Enter")

        password_input = page.locator("input[name='password'], input[type='password']").first
        password_input.wait_for(state="visible")
        password_input.fill(password)
        password_input.press("Enter")

        # Shopping / Buy it again step
        page.get_by_text("Shopping", exact=False).first.wait_for(state="visible")
        page.get_by_text("Shopping", exact=False).first.click()
        page.get_by_text("Buy it again", exact=False).first.wait_for(state="visible")

        # Click CTA and capture an optional popup/new tab if one opens
        cta = page.locator("input[type='submit'][aria-labelledby='stripe-cta-announce']")
        cta.wait_for(state="visible")
        try:
            with context.expect_page(timeout=4000) as popup_info:
                cta.click()
            active_page = popup_info.value
            active_page.wait_for_load_state("domcontentloaded")
        except PlaywrightTimeoutError:
            active_page = page

        # Find and click "Add a bank account" across main page, popups, and iframes
        bank_scope = None
        found_target = None
        for _ in range(12):
            scopes = all_scopes(context, active_page)
            bank_scope, found_target = find_bank_account_trigger(scopes, timeout_per_attempt=250)
            if found_target is not None:
                break

        if found_target is None:
            dump_screen_state(context, active_page, "no_bank_trigger")
            raise RuntimeError("Could not find 'Add a bank account' across pages or iframes.")

        found_target.click(timeout=2000)

        holder_locators = [
            lambda s: s.locator(
                "input[data-testid*='holder' i], input[data-testid*='accountName' i], "
                "input[name*='holder' i], input[id*='holder' i]"
            ),
            lambda s: s.get_by_label(
                re.compile(r"(account\s*holder|name\s*on\s*account|holder\s*name|account\s*name)", re.I)
            ),
            lambda s: s.get_by_placeholder(re.compile(r"(account\s*holder|name)", re.I)),
        ]
        iban_locators = [
            lambda s: s.locator(
                "input[data-testid*='iban' i], input[name*='iban' i], "
                "input[id*='iban' i], input[aria-label*='iban' i]"
            ),
            lambda s: s.get_by_label(re.compile(r"\biban\b", re.I)),
            lambda s: s.get_by_placeholder(re.compile(r"\biban\b", re.I)),
        ]

        holder_scope = fill_with_retry(
            context,
            active_page,
            holder_locators,
            "ajay",
            preferred_scope=bank_scope,
            attempts=15,
            poll_ms=200,
            blur_after=True,
            field_label="account_holder",
        )

        iban_scope = fill_with_retry(
            context,
            active_page,
            iban_locators,
            "SK9475001195381653086790",
            preferred_scope=holder_scope or bank_scope,
            attempts=10,
            poll_ms=200,
            blur_after=True,
            field_label="iban",
        )

        if holder_scope is None or iban_scope is None:
            print(f"Filled holder={holder_scope is not None}, filled iban={iban_scope is not None}")
            dump_screen_state(context, active_page, "missing_holder_or_iban")
            raise RuntimeError("Failed to fill bank account holder name or IBAN.")

        # 3. Click Add / Continue / Weiter after placing name and IBAN
        clicked_bank_continue = click_action_button(
            context,
            active_page,
            {
                "exact": r"^(add|add\s+(your\s+)?bank\s+account|continue|weiter|next|submit|save)$",
                "loose": r"(add\s+(your\s+)?bank\s+account|add\s+bank|continue|weiter|save\s+and\s+continue)",
            },
            preferred_scope=iban_scope,
            max_attempts=10,
            poll_ms=200,
        )

        if not clicked_bank_continue:
            print("Could not click Add/Continue button after IBAN.")
            dump_screen_state(context, active_page, "no_bank_continue")
            raise RuntimeError("Failed to click Add/Continue after filling account holder and IBAN.")

        # 4. Billing address fields (Country first because changing Country reloads address inputs)
        country_scope = fill_with_retry(
            context,
            active_page,
            [
                lambda s: s.locator(
                    "select[autocomplete='country'], select[autocomplete='billing country'], "
                    "select[name*='country' i], select[id*='country' i], "
                    "input[autocomplete='country'], input[name*='country' i], input[id*='country' i]"
                ),
                lambda s: s.get_by_label(re.compile(r"^(billing\s*)?country(\s*/\s*region)?$", re.I)),
            ],
            "Switzerland",
            preferred_scope=iban_scope,
            attempts=18,
            poll_ms=300,
            fallback_values=["Schweiz", "CH"],
            field_label="country",
        )

        if country_scope is not None:
            active_page.wait_for_timeout(500)

        active_addr_scope = country_scope or iban_scope

        name_scope = fill_with_retry(
            context,
            active_page,
            [
                lambda s: s.locator(
                    "input[autocomplete='name'], input[autocomplete='billing name'], "
                    "input[name*='fullName' i], input[id*='fullName' i], "
                    "input[name*='recipient' i], input[id*='recipient' i], "
                    "input[name*='address-ui-widgets-enterAddressFullName' i]"
                ),
                lambda s: s.get_by_label(re.compile(r"^(full\s*name|recipient|name)$", re.I)),
            ],
            "ajay",
            preferred_scope=active_addr_scope,
            attempts=10,
            poll_ms=250,
            blur_after=True,
            field_label="name",
        )

        street_scope = fill_with_retry(
            context,
            active_page,
            [
                lambda s: s.locator(
                    "input[autocomplete='address-line1'], input[autocomplete='billing address-line1'], "
                    "input[autocomplete='street-address'], "
                    "input[name*='Line1' i], input[id*='Line1' i], "
                    "input[name*='line1' i], input[id*='line1' i], "
                    "input[name*='address1' i], input[id*='address1' i], "
                    "input[name*='streetAddress' i], input[id*='streetAddress' i]"
                ),
                lambda s: s.get_by_label(
                    re.compile(r"^(street\s*address\s*1|address\s*line\s*1|street\s*and\s*number|street|address)$", re.I)
                ),
            ],
            "Hauptstrasse 132",
            preferred_scope=name_scope or active_addr_scope,
            attempts=10,
            poll_ms=250,
            blur_after=True,
            field_label="street1",
        )

        postal_scope = fill_with_retry(
            context,
            active_page,
            [
                lambda s: s.locator(
                    "input[autocomplete='postal-code'], input[autocomplete='billing postal-code'], "
                    "input[name*='postal' i], input[id*='postal' i], "
                    "input[name*='zip' i], input[id*='zip' i], "
                    "input[name*='plz' i], input[id*='plz' i]"
                ),
                lambda s: s.get_by_label(re.compile(r"^(postal\s*code|post\s*code|zip(\s*code)?|plz|postleitzahl)$", re.I)),
            ],
            "1125",
            preferred_scope=street_scope or active_addr_scope,
            attempts=10,
            poll_ms=250,
            blur_after=True,
            field_label="postal",
        )

        city_scope = fill_with_retry(
            context,
            active_page,
            [
                lambda s: s.locator(
                    "input[autocomplete='address-level2'], input[autocomplete='billing address-level2'], "
                    "input[name*='city' i], input[id*='city' i], "
                    "input[name*='town' i], input[id*='town' i], "
                    "input[name*='ort' i], input[id*='ort' i], "
                    "input[name*='stadt' i], input[id*='stadt' i]"
                ),
                lambda s: s.get_by_label(re.compile(r"^(city|town|locality|ort|stadt)$", re.I)),
            ],
            "Monnaz",
            preferred_scope=postal_scope or street_scope or active_addr_scope,
            attempts=10,
            poll_ms=250,
            blur_after=True,
            field_label="city",
        )

        phone_scope = fill_with_retry(
            context,
            active_page,
            [
                lambda s: s.locator(
                    "input[autocomplete='tel'], input[autocomplete='tel-national'], "
                    "input[type='tel'], input[name*='phone' i], input[id*='phone' i], "
                    "input[name*='telefon' i], input[id*='telefon' i]"
                ),
                lambda s: s.get_by_label(re.compile(r"^(phone(\s*number)?|telefon(nummer)?)$", re.I)),
            ],
            "0216683268",
            preferred_scope=city_scope or street_scope or active_addr_scope,
            attempts=10,
            poll_ms=250,
            blur_after=True,
            field_label="phone",
        )

        active_page.wait_for_timeout(500)
        dump_screen_state(context, active_page, "before_final_continue")

        # 5. Click Continue / Weiter / Add / Use this address across ALL scopes after placing address
        clicked_addr_continue = click_action_button(
            context,
            active_page,
            {
                "exact": r"^(continue|weiter|add|add\s+(your\s+)?bank\s+account|use\s+this\s+address|save\s+address|submit|save|next|done)$",
                "loose": r"(continue|weiter|use\s+this\s+address|save\s+address|add\s+address|add\s+bank|submit|save)",
            },
            preferred_scope=None,
            max_attempts=12,
            poll_ms=250,
        )

        if not clicked_addr_continue:
            print("Continue button not clicked; trying Enter on last filled input...")
            try:
                last_scope = phone_scope or city_scope or postal_scope or street_scope or name_scope
                if last_scope is not None:
                    last_scope.locator("input:visible").last.press("Enter")
            except PlaywrightError:
                pass

        active_page.wait_for_timeout(10000)

    finally:
        if browser is not None:
            try:
                browser.close()
            except PlaywrightError:
                pass
        try:
            playwright.stop()
        except PlaywrightError:
            pass


if __name__ == "__main__":
    threads = []
    for i in range(1):
        t = threading.Thread(
            target=open_page,
            args=(f"https://amazon.de?{i}", "hawraa9109111997@outlook.pt", "prime100"),
        )
        t.start()
        threads.append(t)

    for t in threads:
        t.join()