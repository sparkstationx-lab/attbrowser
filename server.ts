import express from "express";
import path from "path";
import {
  createSimulatedBrowserContext,
  dumpScreenState,
  runAutomationWorkflow,
  type WorkflowConfig,
  type WorkflowRunResult,
} from "./src/automationEngine.js";

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(process.cwd(), "public");

app.use(express.json());
app.use(express.static(PUBLIC_DIR));

// In-memory store for workflow run history (replaces transient CLI stdout)
const runHistory: WorkflowRunResult[] = [];

const WORKFLOW_DEFINITION = {
  name: "attbrowser",
  runtimeMode: "in-memory-dom-simulation",
  stages: [
    {
      id: "sign_in",
      label: "Navigate & Sign-In",
      selectors: ["role=link[name=/sign in/i]", "input[name='email']", "input[name='password']"],
    },
    {
      id: "navigation_cta",
      label: "Shopping & Checkout CTA (Popup Capture)",
      selectors: ["text=Shopping", "text=Buy it again", "input[type='submit'][aria-labelledby='stripe-cta-announce']"],
    },
    {
      id: "bank_trigger",
      label: "Cross-Frame Bank Account Trigger",
      selectors: ["[data-testid='creatable-sleeve-BankAccount-text']", "[data-testid*='BankAccount' i]", "text=/add\\s+a\\s+bank\\s+account/i"],
    },
    {
      id: "bank_fields",
      label: "Account Holder & IBAN + Continue",
      selectors: ["input[name*='holder' i]", "input[name*='iban' i]", "button:has-text(/add|continue|weiter/i)"],
    },
    {
      id: "billing_address",
      label: "Billing Address (Country -> Name -> Street -> Postal -> City -> Phone)",
      selectors: ["select[autocomplete='country']", "input[autocomplete='name']", "input[autocomplete='address-line1']", "input[autocomplete='postal-code']", "input[autocomplete='address-level2']", "input[autocomplete='tel']"],
    },
  ],
};

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "attbrowser",
    runtime: "node",
    browserEngine: "in-memory-simulation",
  });
});

app.get("/api/workflow", (_req, res) => {
  res.json(WORKFLOW_DEFINITION);
});

app.get("/api/runs", (_req, res) => {
  res.json({ runs: runHistory });
});

app.post("/api/inspect", (req, res) => {
  const targetUrl =
    typeof req.body?.url === "string" && req.body.url.trim()
      ? req.body.url.trim()
      : process.env.TARGET_URL || "https://example.com";
  const label =
    typeof req.body?.label === "string" && req.body.label.trim()
      ? req.body.label.trim()
      : "interactive_scope_inspection";

  const context = createSimulatedBrowserContext(targetUrl);
  const dump = dumpScreenState(context, context.pages[0], label);
  res.json(dump);
});

app.post("/api/run", async (req, res) => {
  const body = req.body ?? {};
  const config: WorkflowConfig = {
    url: String(body.url || process.env.TARGET_URL || "https://example.com"),
    email: String(body.email || process.env.AUTOMATION_EMAIL || "user@example.com"),
    password: String(body.password || process.env.AUTOMATION_PASSWORD || "example-pass"),
    accountHolder: String(body.accountHolder || "Jane Doe"),
    iban: String(body.iban || "CH9300762011623852957"),
    country: String(body.country || "Switzerland"),
    fullName: String(body.fullName || "Jane Doe"),
    street1: String(body.street1 || "Bahnhofstrasse 1"),
    postalCode: String(body.postalCode || "8001"),
    city: String(body.city || "Zurich"),
    phone: String(body.phone || "0440000000"),
    workers: Number(body.workers) || 1,
  };

  const result = await runAutomationWorkflow(config);
  runHistory.unshift(result);
  if (runHistory.length > 25) {
    runHistory.length = 25;
  }

  res.status(result.status === "completed" ? 200 : 422).json(result);
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`attbrowser server listening on http://0.0.0.0:${PORT}`);
});
