"use client";

import { useActionState, useState } from "react";

import type { ActionState } from "@/app/actions/workspace";
import type { ProfileInput } from "@/services/workspace";

/**
 * The business profile form.
 *
 * This is the most important screen in the product. Everything OfficePilot
 * generates is grounded in what gets typed here, and a thin profile produces
 * output indistinguishable from a free chatbot. So the copy leans on WHY each
 * field matters rather than just labelling it — people fill in fields they
 * understand the point of.
 */

type ServiceRow = ProfileInput["services"][number];

const emptyService: ServiceRow = {
  name: "",
  description: "",
  rateCents: 0,
  unit: "project",
};

function centsToInput(cents: number): string {
  return cents ? (cents / 100).toString() : "";
}

function inputToCents(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
}

const labelClass = "block text-sm font-medium text-neutral-900 dark:text-neutral-100";
const hintClass = "mt-1 text-sm text-neutral-500 dark:text-neutral-400";
const inputClass =
  "mt-2 block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-neutral-900 shadow-sm outline-none transition focus:border-neutral-900 focus:ring-2 focus:ring-neutral-900/10 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:border-neutral-400 dark:focus:ring-neutral-100/10";

export function ProfileForm({
  action,
  initial,
  submitLabel,
  refCode,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial?: Partial<ProfileInput>;
  submitLabel: string;
  refCode?: string | null;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false });
  const [services, setServices] = useState<ServiceRow[]>(
    initial?.services?.length ? initial.services : [{ ...emptyService }],
  );

  const fieldError = (name: string) => state.fieldErrors?.[name]?.[0];

  return (
    <form action={formAction} className="space-y-10">
      {/* The services list is dynamic, so it travels as JSON rather than as a
          pile of indexed form fields the server would have to reassemble. */}
      <input type="hidden" name="services" value={JSON.stringify(services)} />
      {refCode ? <input type="hidden" name="refCode" value={refCode} /> : null}

      <section className="space-y-6">
        <div>
          <label htmlFor="name" className={labelClass}>
            Business name
          </label>
          <input
            id="name"
            name="name"
            required
            maxLength={120}
            defaultValue={initial?.name ?? ""}
            placeholder="Northwind Advisory"
            className={inputClass}
          />
          {fieldError("name") ? (
            <p className="mt-1 text-sm text-red-600">{fieldError("name")}</p>
          ) : null}
        </div>

        <div>
          <label htmlFor="whatWeDo" className={labelClass}>
            What you do
          </label>
          <p className={hintClass}>
            One paragraph, as you would explain it to a prospective client. This
            is the single biggest influence on how your documents read.
          </p>
          <textarea
            id="whatWeDo"
            name="whatWeDo"
            rows={4}
            maxLength={2000}
            defaultValue={initial?.whatWeDo ?? ""}
            placeholder="We help small logistics companies fix the operational bottlenecks that show up as missed deliveries and manual data entry…"
            className={inputClass}
          />
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <h2 className={labelClass}>Services and rates</h2>
          <p className={hintClass}>
            Real names and real numbers. Documents quote these directly, so
            anything left blank is a number the AI would otherwise invent.
          </p>
        </div>

        <div className="space-y-4">
          {services.map((service, i) => (
            <div
              key={i}
              className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800"
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 space-y-3">
                  <input
                    aria-label={`Service ${i + 1} name`}
                    value={service.name}
                    maxLength={120}
                    placeholder="Fractional Ops Lead"
                    onChange={(e) =>
                      setServices((prev) =>
                        prev.map((s, j) => (j === i ? { ...s, name: e.target.value } : s)),
                      )
                    }
                    className={`${inputClass} mt-0`}
                  />
                  <textarea
                    aria-label={`Service ${i + 1} description`}
                    value={service.description}
                    rows={2}
                    maxLength={600}
                    placeholder="What the client actually receives, in the words you use with them."
                    onChange={(e) =>
                      setServices((prev) =>
                        prev.map((s, j) =>
                          j === i ? { ...s, description: e.target.value } : s,
                        ),
                      )
                    }
                    className={`${inputClass} mt-0`}
                  />
                  <div className="flex gap-3">
                    <div className="flex-1">
                      <input
                        aria-label={`Service ${i + 1} rate`}
                        inputMode="decimal"
                        value={centsToInput(service.rateCents)}
                        placeholder="4500"
                        onChange={(e) =>
                          setServices((prev) =>
                            prev.map((s, j) =>
                              j === i ? { ...s, rateCents: inputToCents(e.target.value) } : s,
                            ),
                          )
                        }
                        className={`${inputClass} mt-0`}
                      />
                    </div>
                    <div className="flex-1">
                      <input
                        aria-label={`Service ${i + 1} unit`}
                        value={service.unit}
                        maxLength={40}
                        placeholder="month"
                        onChange={(e) =>
                          setServices((prev) =>
                            prev.map((s, j) => (j === i ? { ...s, unit: e.target.value } : s)),
                          )
                        }
                        className={`${inputClass} mt-0`}
                      />
                    </div>
                  </div>
                </div>

                {services.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setServices((prev) => prev.filter((_, j) => j !== i))}
                    aria-label={`Remove service ${i + 1}`}
                    className="rounded-lg px-2 py-1 text-sm text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                  >
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>

        {services.length < 20 ? (
          <button
            type="button"
            onClick={() => setServices((prev) => [...prev, { ...emptyService }])}
            className="rounded-lg border border-dashed border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-900"
          >
            Add another service
          </button>
        ) : null}
      </section>

      <section className="space-y-6">
        <div>
          <label htmlFor="toneNotes" className={labelClass}>
            How you write
          </label>
          <p className={hintClass}>
            The difference between output that sounds like you and output that
            sounds like everyone. Be specific and include the things you never
            do.
          </p>
          <textarea
            id="toneNotes"
            name="toneNotes"
            rows={3}
            maxLength={2000}
            defaultValue={initial?.toneNotes ?? ""}
            placeholder="Direct and unfussy. Short paragraphs. We state the price early rather than burying it. We never use the word synergy."
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="positioning" className={labelClass}>
            Why clients pick you
          </label>
          <p className={hintClass}>
            The real reason, not the marketing line.
          </p>
          <textarea
            id="positioning"
            name="positioning"
            rows={3}
            maxLength={2000}
            defaultValue={initial?.positioning ?? ""}
            className={inputClass}
          />
        </div>
      </section>

      <section className="space-y-6">
        <div>
          <h2 className={labelClass}>Standard terms</h2>
          <p className={hintClass}>
            Pasted verbatim into proposals, so you never retype them and never
            send a document with the wrong terms on it.
          </p>
        </div>

        <div>
          <label htmlFor="paymentTerms" className="text-sm text-neutral-700 dark:text-neutral-300">
            Payment terms
          </label>
          <textarea
            id="paymentTerms"
            name="paymentTerms"
            rows={2}
            maxLength={2000}
            defaultValue={initial?.boilerplate?.paymentTerms ?? ""}
            placeholder="50% on signature, 50% on delivery. Net 14."
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="scopeChanges" className="text-sm text-neutral-700 dark:text-neutral-300">
            Scope changes
          </label>
          <textarea
            id="scopeChanges"
            name="scopeChanges"
            rows={2}
            maxLength={2000}
            defaultValue={initial?.boilerplate?.scopeChanges ?? ""}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="cancellation" className="text-sm text-neutral-700 dark:text-neutral-300">
            Cancellation
          </label>
          <textarea
            id="cancellation"
            name="cancellation"
            rows={2}
            maxLength={2000}
            defaultValue={initial?.boilerplate?.cancellation ?? ""}
            className={inputClass}
          />
        </div>
      </section>

      {state.message ? (
        <p
          role="status"
          className={
            state.ok
              ? "text-sm text-green-700 dark:text-green-400"
              : "text-sm text-red-600 dark:text-red-400"
          }
        >
          {state.message}
        </p>
      ) : null}

      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
        >
          {pending ? "Saving…" : submitLabel}
        </button>
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          You can change any of this later.
        </p>
      </div>
    </form>
  );
}
