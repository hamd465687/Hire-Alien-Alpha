/* =====================================================================
   ai/provider.js — one interface, any AI provider
   ---------------------------------------------------------------------
   Mirrors the VoiceProvider pattern already in channels/, for the same
   reason: swapping OpenAI for Anthropic should be a new file here and a
   changed environment variable, not a search-and-replace through the
   application.

   WHAT A PROVIDER MUST DO
   Return the reply AND the token counts. A provider that returns only
   text cannot be billed for, so the counts are part of the contract
   rather than an optional extra some implementation might forget.

   ON RETENTION — this is Option C, and it is the whole point
   The prompt passes through this layer to reach the provider and is
   never written to disk, log, or database. Only counts survive. That
   is enforced here, in one place, so it cannot be quietly undone by an
   unrelated change elsewhere: nothing in this file or its callers takes
   a prompt as an argument to anything that persists.
===================================================================== */

class AIProvider {
  constructor(credentials = {}, options = {}) {
    if (new.target === AIProvider) {
      throw new Error('AIProvider is an interface. Use a provider that implements it.');
    }
    this.credentials = credentials;
    this.options = options;
    AIProvider.assertComplete(new.target);
  }

  static get id() { throw new Error('A provider must declare a static id.'); }
  static get label() { return this.id; }

  /* Checked against the PROTOTYPE CHAIN, not the instance. Checking
     `typeof this[m]` would pass for every subclass, because the base
     defines each method as a stub that throws — so an incomplete
     provider would look complete and fail mid-conversation instead of
     at startup. The same mistake was already made and fixed once in
     VoiceProvider; it is not repeated here. */
  static assertComplete(Cls) {
    for (const m of AIProvider.REQUIRED) {
      if (typeof Cls.prototype[m] !== 'function' || Cls.prototype[m] === AIProvider.prototype[m]) {
        throw new Error(`${Cls.name} does not implement ${m}() — every AI provider must.`);
      }
    }
  }

  /** Confirm the credentials work. */
  async verifyCredentials() { throw new Error('not implemented'); }

  /**
   * One completion.
   * MUST return { reply, usage: { inputTokens, outputTokens }, model }.
   * The counts are what makes billing possible, so they are required.
   */
  async complete() { throw new Error('not implemented'); }

  /** Models this provider can be asked for. */
  async listModels() { throw new Error('not implemented'); }
}

AIProvider.REQUIRED = ['verifyCredentials', 'complete', 'listModels'];

/* ===================================================================== */

class OpenAIProvider extends AIProvider {
  static get id() { return 'openai'; }
  static get label() { return 'OpenAI'; }

  base() {
    return (this.options.baseUrl || process.env.OPENAI_API_BASE || 'https://api.openai.com/v1').replace(/\/$/, '');
  }

  headers() {
    const h = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.credentials.apiKey}`,
    };
    /* Which project this request is billed to inside our organisation.
       Sent per-request rather than per-customer-project, so attribution
       does not depend on an API that throttles at scale — the ledger
       remains the source of truth either way. */
    if (this.credentials.projectId) h['OpenAI-Project'] = this.credentials.projectId;
    if (this.credentials.organizationId) h['OpenAI-Organization'] = this.credentials.organizationId;
    return h;
  }

  async verifyCredentials() {
    if (!this.credentials.apiKey) return { ok: false, error: 'No OpenAI key configured on this server.' };
    try {
      const res = await fetch(`${this.base()}/models`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        return { ok: false, error: d.error?.message || `OpenAI replied ${res.status}.` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: 'Could not reach OpenAI: ' + err.message };
    }
  }

  async complete({ model, systemPrompt, userMessage, messages, maxTokens = 800, temperature = 0.7 }) {
    const chat = messages || [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      { role: 'user', content: userMessage },
    ];

    /* =====================================================================
       TWO REFUSALS THAT ARE ABOUT HOW WE ASKED, NOT WHAT WE ASKED

       OpenAI's newer models reject two things this request has always
       sent, and both come back as a plain 400:

         "Unsupported parameter: 'max_tokens' is not supported with this
          model. Use 'max_completion_tokens' instead."

         "Unsupported value: 'temperature' does not support 0.7 with
          this model. Only the default (1) is supported."

       A 400 is not retryable and is not "the model does not exist", so
       nothing upstream caught either one — and every text reply on
       every channel failed while phone calls, which take a different
       route entirely, carried on working. That is exactly the shape
       the owner reported: calls fine, website and WhatsApp dead.

       Each refusal names the fix in its own sentence, so the request is
       made again the way the model asks for. Tried at most twice, and
       only for a refusal that says this — anything else is still
       reported as itself. */
    const attempt = async (shape) => {
      const body = { model, messages: chat };
      if (shape.tokensKey) body[shape.tokensKey] = maxTokens;
      if (shape.sendTemperature) body.temperature = temperature;

      const res = await fetch(`${this.base()}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const m = data.error?.message || `OpenAI replied ${res.status}.`;
        const err = new Error(m);
        err.status = res.status;
        err.retryable = res.status === 429 || res.status >= 500;
        err.wrongTokensKey = /max_tokens/.test(m) && /max_completion_tokens/.test(m);
        err.wrongTemperature = /temperature/i.test(m) && /unsupported|does not support/i.test(m);
        throw err;
      }
      return data;
    };

    let shape = { tokensKey: 'max_tokens', sendTemperature: true };
    let data;
    for (let tries = 0; ; tries += 1) {
      try {
        data = await attempt(shape);
        break;
      } catch (err) {
        if (tries >= 2) throw err;
        if (err.wrongTokensKey) { shape = { ...shape, tokensKey: 'max_completion_tokens' }; continue; }
        if (err.wrongTemperature) { shape = { ...shape, sendTemperature: false }; continue; }
        throw err;
      }
    }

    /* If the provider does not report usage we cannot bill honestly, so
       this fails loudly rather than guessing a number and charging for
       it. Charging a customer an estimate is worse than an error. */
    const usage = data.usage;
    if (!usage || typeof usage.prompt_tokens !== 'number') {
      throw new Error('OpenAI did not report token usage — refusing to bill an estimate.');
    }

    return {
      reply: data.choices?.[0]?.message?.content || '',
      model: data.model || model,
      usage: {
        inputTokens: usage.prompt_tokens,
        outputTokens: usage.completion_tokens || 0,
      },
    };
  }

  /* Turns pieces of a business's documents into vectors, so their AI
     can find the right paragraph for a question that is worded nothing
     like the document.

     Needed because an AI-included customer has no key of their own:
     without this, their documents were indexed by keyword matching
     alone and the agent denied having files the owner could see. */
  async embed({ model, input }) {
    const texts = Array.isArray(input) ? input : [input];

    const res = await fetch(`${this.base()}/embeddings`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model, input: texts }),
      signal: AbortSignal.timeout(60000),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error?.message || `OpenAI replied ${res.status}.`);
      err.status = res.status;
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }

    /* The order OpenAI returns is not guaranteed to match the order
       sent — each item carries its own index. Sorting by it rather than
       trusting the array order keeps every vector attached to the right
       piece of text; getting this wrong would answer questions from the
       wrong paragraph, which is far worse than not answering. */
    const rows = (data.data || []).slice().sort((a, b) => (a.index || 0) - (b.index || 0));
    if (rows.length !== texts.length) {
      throw new Error(`OpenAI returned ${rows.length} vectors for ${texts.length} pieces of text.`);
    }

    return {
      model: data.model || model,
      vectors: rows.map(r => r.embedding),
      /* Embeddings report prompt_tokens only; there is no output. */
      usage: { inputTokens: data.usage?.prompt_tokens || 0, outputTokens: 0 },
    };
  }

  async listModels() {
    const res = await fetch(`${this.base()}/models`, { headers: this.headers(), signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`OpenAI replied ${res.status}.`);
    const d = await res.json();
    return (d.data || []).map(m => m.id).filter(id => /^gpt-/.test(id)).sort();
  }
}

/* ===================================================================== */

const PROVIDERS = new Map([[OpenAIProvider.id, OpenAIProvider]]);

function registerProvider(P) {
  if (!(P.prototype instanceof AIProvider)) throw new Error(`${P.name} must extend AIProvider.`);
  AIProvider.assertComplete(P);   // fail at startup, not mid-conversation
  PROVIDERS.set(P.id, P);
  return P;
}

function createProvider(id, credentials, options) {
  const P = PROVIDERS.get(id || process.env.MANAGED_AI_PROVIDER || 'openai');
  if (!P) throw new Error(`No AI provider called "${id}".`);
  return new P(credentials, options);
}

function listProviders() {
  return [...PROVIDERS.values()].map(P => ({ id: P.id, label: P.label }));
}

module.exports = { AIProvider, OpenAIProvider, registerProvider, createProvider, listProviders };
