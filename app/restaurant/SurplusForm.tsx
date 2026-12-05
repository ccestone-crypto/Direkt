"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CATEGORIES, type Channel, type FoodCategory, type MenuItem, type Restaurant, type SurplusItem } from "@/lib/types";
import { preparedFoodHold, summarizeEntry, type TaxProfile } from "@/lib/surplus";
import { loadEntries, saveEntry } from "@/lib/store";
import { serviceDateOf } from "@/lib/plan";
import type { Account } from "@/lib/demo";

interface Props {
  accounts: Account[];
  menu: MenuItem[];
  disclaimer: string;
}

function taxProfile(a: Account): TaxProfile {
  return {
    entityType: a.entityType,
    taxYear: a.taxYear,
    taxableIncome: a.taxableIncome,
    marginalRate: a.marginalRate,
    ytdDeductions: a.ytdDeductions,
    carryforwards: a.carryforwards,
  };
}

/** An item row on the form. Keeps lbsPerUnit so pounds follow quantity until edited by hand. */
interface Row extends SurplusItem {
  lbsPerUnit: number;
  poundsEdited: boolean;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const lbs = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 1 })} lb`;

const CATEGORY_ORDER = Object.keys(CATEGORIES) as FoodCategory[];

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * Default pickup time for a datetime-local input: today at 9:00 pm for restaurants
 * (surplus at close) and 10:00 am for grocers (the morning pull).
 */
function defaultReadyAt(channel: Channel): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${channel === "grocery" ? "10:00" : "21:00"}`;
}

function formatReady(value: string): string {
  if (!value) return "Not set";
  const d = new Date(value);
  return d.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function num(value: string): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

const blankCustom = {
  name: "",
  category: "hot_prepared" as FoodCategory,
  unit: "each",
  unitFmv: "",
  unitBasis: "",
  lbsPerUnit: "",
};

export default function SurplusForm({ accounts, menu: allItems, disclaimer }: Props) {
  const locations = useMemo(() => accounts.flatMap((a) => a.locations), [accounts]);
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const account = accounts.find((a) => a.locations.some((l) => l.id === locationId)) ?? accounts[0];
  const tax = useMemo(() => taxProfile(account), [account]);
  const groupName = account.name.replace(/ \(demo account\)$/, "");
  const marginalRateNote = account.marginalRateNote;
  const menu = useMemo(() => allItems.filter((m) => m.channel === account.channel), [allItems, account.channel]);
  const [readyAt, setReadyAt] = useState("");
  const [safeHarbor, setSafeHarbor] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [pickSku, setPickSku] = useState(menu[0]?.sku ?? "");
  const [pickQty, setPickQty] = useState("1");
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState(blankCustom);
  const [error, setError] = useState<string | null>(null);
  const [logged, setLogged] = useState<string | null>(null);
  const [loggedDate, setLoggedDate] = useState<string | null>(null);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const [loggedDeductions, setLoggedDeductions] = useState(0);
  const customNameRef = useRef<HTMLInputElement>(null);

  // Set on the client so the server-rendered time matches the user's timezone.
  // Restaurants and grocers have different defaults, so reset when the account changes.
  useEffect(() => {
    setReadyAt(defaultReadyAt(account.channel));
    setPickSku(menu[0]?.sku ?? "");
  }, [account.channel, menu]);

  // Count entries this account already logged in this browser toward its year-to-date total.
  useEffect(() => {
    const refresh = () => {
      let total = 0;
      for (const e of loadEntries()) {
        const loc = account.locations.find((l) => l.id === e.locationId);
        if (!loc) continue;
        total += summarizeEntry(e.items, { safeHarbor: e.safeHarbor, location: loc, tax: { ...tax, ytdDeductions: 0 } })
          .totalDeduction;
      }
      setLoggedDeductions(total);
    };
    refresh();
    window.addEventListener("direkt:entries", refresh);
    return () => window.removeEventListener("direkt:entries", refresh);
  }, [account, tax]);
  useEffect(() => {
    if (customOpen) customNameRef.current?.focus();
  }, [customOpen]);

  const location = locations.find((l) => l.id === locationId) ?? locations[0];
  const hold = location ? preparedFoodHold(location) : null;

  const ytdTax = useMemo(() => ({ ...tax, ytdDeductions: tax.ytdDeductions + loggedDeductions }), [tax, loggedDeductions]);
  const summary = useMemo(
    () => (location ? summarizeEntry(rows, { safeHarbor, location, tax: ytdTax }) : null),
    [rows, safeHarbor, location, ytdTax],
  );

  function changeLocation(id: string) {
    const next = accounts.find((a) => a.locations.some((l) => l.id === id));
    // Items belong to one account's menu or shelf, so start over when the account changes.
    if (next && next.id !== account.id) setRows([]);
    setLocationId(id);
    setLogged(null);
  }

  function addRow(row: Omit<Row, "id">) {
    const id = newId();
    setRows((r) => [...r, { ...row, id }]);
    setLastAdded(id);
    setLogged(null);
  }

  function addFromMenu(e: React.FormEvent) {
    e.preventDefault();
    const m = menu.find((x) => x.sku === pickSku);
    const qty = num(pickQty);
    if (!m) return;
    if (qty <= 0) {
      setError("Enter a quantity above zero.");
      return;
    }
    setError(null);
    // The same menu item added again goes onto its existing line.
    const existing = rows.find((r) => r.sku === m.sku);
    if (existing) {
      updateRow(existing.id, { quantity: existing.quantity + qty });
      setLastAdded(existing.id);
      return;
    }
    addRow({
      sku: m.sku,
      name: m.name,
      category: m.category,
      unit: m.unit,
      quantity: qty,
      pounds: round1(qty * m.lbsPerUnit),
      lbsPerUnit: m.lbsPerUnit,
      poundsEdited: false,
      unitFmv: m.unitPrice,
      unitBasis: m.unitCost,
    });
    setPickQty("1");
  }

  function addCustom(e: React.FormEvent) {
    e.preventDefault();
    const fmv = num(custom.unitFmv);
    const basis = num(custom.unitBasis);
    if (!custom.name.trim()) return setError("Give the item a name.");
    if (fmv <= 0) return setError("Enter the price for one unit.");
    if (!safeHarbor && basis <= 0) {
      return setError("Enter the cost for one unit, or turn on the 25% safe harbor.");
    }
    setError(null);
    const per = num(custom.lbsPerUnit) || 1;
    addRow({
      sku: null,
      name: custom.name.trim(),
      category: custom.category,
      unit: custom.unit.trim() || "each",
      quantity: 1,
      pounds: per,
      lbsPerUnit: per,
      poundsEdited: false,
      unitFmv: fmv,
      unitBasis: basis,
    });
    setCustom(blankCustom);
    setCustomOpen(false);
  }

  function updateRow(id: string, patch: Partial<Row>) {
    setRows((rs) =>
      rs.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, ...patch };
        if (patch.quantity !== undefined && !next.poundsEdited) next.pounds = round1(next.quantity * next.lbsPerUnit);
        return next;
      }),
    );
    setLogged(null);
  }

  function removeRow(id: string) {
    setRows((rs) => rs.filter((r) => r.id !== id));
    setLogged(null);
  }

  function logSurplus() {
    if (!location || !summary) return;
    if (rows.length === 0) return setError("Add at least one item before logging.");
    if (!readyAt) return setError("Set the time the food will be ready for pickup.");
    const items: SurplusItem[] = rows.map(({ lbsPerUnit: _l, poundsEdited: _p, ...item }) => item);
    const readyIso = new Date(readyAt).toISOString();
    saveEntry({
      id: newId(),
      locationId: location.id,
      readyAt: readyIso,
      safeHarbor,
      items,
      createdAt: new Date().toISOString(),
    });
    setError(null);
    const goingOut = summary.totalPounds - summary.heldBackPounds;
    setLogged(
      `Logged ${lbs(goingOut)} from ${location.name}, ready ${formatReady(readyAt)}. ` +
        `Deduction ${usd.format(summary.totalDeduction)}.` +
        (summary.heldBackPounds > 0 ? ` ${lbs(summary.heldBackPounds)} of prepared food held back.` : ""),
    );
    setLoggedDate(serviceDateOf({ readyAt: readyIso }));
    setRows([]);
  }

  const menuByCategory = CATEGORY_ORDER.map((c) => ({ c, items: menu.filter((m) => m.category === c) })).filter(
    (g) => g.items.length,
  );

  return (
    <main className="surplus">
      <section className="entry" aria-labelledby="entry-title">
        <h1 id="entry-title" className="page-title">Today&rsquo;s surplus</h1>
        <p className="lede">
          Log what&rsquo;s left after close or the morning pull. Direkt works out the deduction on each item and
          holds back anything that shouldn&rsquo;t be donated.
        </p>

        <div className="panel location-panel">
          <label className="field">
            <span className="field-label">Location</span>
            <select value={locationId} onChange={(e) => changeLocation(e.target.value)}>
              {accounts.map((a) => (
                <optgroup key={a.id} label={a.name}>
                  {a.locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}, {l.neighborhood}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {location && (
            <div className="location-meta">
              <p className="address">{location.address}, San Francisco {location.zip}</p>
              <p className={`inspection inspection-${location.safety}`}>
                <span className="status-dot" aria-hidden="true" />
                {inspectionText(location)}
              </p>
            </div>
          )}
        </div>

        <div className="panel settings-panel">
          <label className="field">
            <span className="field-label">Ready for pickup</span>
            <input type="datetime-local" value={readyAt} onChange={(e) => setReadyAt(e.target.value)} />
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={safeHarbor}
              onChange={(e) => setSafeHarbor(e.target.checked)}
            />
            <span>
              <strong>Use the 25% safe harbor</strong>
              <span className="hint">
                For kitchens without dish-level costs. Each item&rsquo;s cost is set to 25% of its price,
                so the deduction comes to half the price.
              </span>
            </span>
          </label>
        </div>

        <form className="panel add-panel" onSubmit={addFromMenu} aria-label="Add a menu item">
          <label className="field grow">
            <span className="field-label">{account.channel === "grocery" ? "Product" : "Menu item"}</span>
            <select value={pickSku} onChange={(e) => setPickSku(e.target.value)}>
              {menuByCategory.map(({ c, items }) => (
                <optgroup key={c} label={CATEGORIES[c].label}>
                  {items.map((m) => (
                    <option key={m.sku} value={m.sku}>
                      {m.name} ({usd.format(m.unitPrice)} / {m.unit})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="field qty">
            <span className="field-label">Quantity</span>
            <input inputMode="decimal" value={pickQty} onChange={(e) => setPickQty(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-secondary">Add item</button>
          <button
            type="button"
            className="btn-link"
            aria-expanded={customOpen}
            onClick={() => setCustomOpen((o) => !o)}
          >
            {customOpen ? "Close" : account.channel === "grocery" ? "Add a product that isn't listed" : "Add an item that isn't on the menu"}
          </button>
        </form>

        {customOpen && (
          <form className="panel custom-panel" onSubmit={addCustom} aria-label="Add an item that isn't listed">
            <label className="field grow">
              <span className="field-label">Item</span>
              <input ref={customNameRef} value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">Category</span>
              <select
                value={custom.category}
                onChange={(e) => setCustom({ ...custom, category: e.target.value as FoodCategory })}
              >
                {CATEGORY_ORDER.map((c) => (
                  <option key={c} value={c}>{CATEGORIES[c].label}</option>
                ))}
              </select>
            </label>
            <label className="field small">
              <span className="field-label">Unit</span>
              <input value={custom.unit} onChange={(e) => setCustom({ ...custom, unit: e.target.value })} />
            </label>
            <label className="field small">
              <span className="field-label">Price</span>
              <input inputMode="decimal" value={custom.unitFmv} onChange={(e) => setCustom({ ...custom, unitFmv: e.target.value })} />
            </label>
            <label className="field small">
              <span className="field-label">Cost</span>
              <input
                inputMode="decimal"
                value={safeHarbor ? "" : custom.unitBasis}
                placeholder={safeHarbor ? "25% of price" : ""}
                disabled={safeHarbor}
                onChange={(e) => setCustom({ ...custom, unitBasis: e.target.value })}
              />
            </label>
            <label className="field small">
              <span className="field-label">Lb per unit</span>
              <input inputMode="decimal" value={custom.lbsPerUnit} onChange={(e) => setCustom({ ...custom, lbsPerUnit: e.target.value })} />
            </label>
            <button type="submit" className="btn btn-secondary">Add item</button>
          </form>
        )}

        {error && <p className="error" role="alert">{error}</p>}

        {rows.length === 0 ? (
          <p className="empty">
            Nothing logged yet. Pick an item above and add it, then adjust quantities and pounds below.
          </p>
        ) : (
          <div className="items-wrap">
            <table className="items">
              <caption className="sr-only">Items logged for tonight</caption>
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col" className="num">Qty</th>
                  <th scope="col" className="num">Pounds</th>
                  <th scope="col" className="num">Price</th>
                  <th scope="col" className="num">Cost</th>
                  <th scope="col" className="num">Deduction</th>
                  <th scope="col"><span className="sr-only">Remove</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const line = summary?.lines.find((l) => l.itemId === r.id);
                  return (
                    <tr key={r.id} className={line?.heldBack ? "held" : undefined}>
                      <th scope="row">
                        <span className="item-name">
                          <span className="dot" style={{ background: CATEGORIES[r.category].dot }} aria-hidden="true" />
                          <span>
                            {r.name}
                            <span className="item-sub">{CATEGORIES[r.category].label}, per {r.unit}</span>
                          </span>
                        </span>
                      </th>
                      <td className="num" data-label="Qty">
                        <input
                          aria-label={`Quantity of ${r.name}`}
                          type="number" min="0" step="any"
                          value={r.quantity}
                          onChange={(e) => updateRow(r.id, { quantity: num(e.target.value) })}
                        />
                      </td>
                      <td className="num" data-label="Pounds">
                        <input
                          aria-label={`Pounds of ${r.name}`}
                          type="number" min="0" step="any"
                          value={r.pounds}
                          onChange={(e) => updateRow(r.id, { pounds: num(e.target.value), poundsEdited: true })}
                        />
                      </td>
                      <td className="num" data-label="Price">
                        <input
                          aria-label={`Price of ${r.name}`}
                          type="number" min="0" step="any"
                          value={r.unitFmv}
                          onChange={(e) => updateRow(r.id, { unitFmv: num(e.target.value) })}
                        />
                      </td>
                      <td className="num" data-label="Cost">
                        {safeHarbor ? (
                          <span className="derived">{usd.format(line?.unitBasis ?? 0)}</span>
                        ) : (
                          <input
                            aria-label={`Cost of ${r.name}`}
                            type="number" min="0" step="any"
                            value={r.unitBasis}
                            onChange={(e) => updateRow(r.id, { unitBasis: num(e.target.value) })}
                          />
                        )}
                      </td>
                      <td className="num deduction" data-label="Deduction">
                        {line?.heldBack ? <span className="held-tag">Held back</span> : usd.format(line?.deduction ?? 0)}
                      </td>
                      <td className="remove-cell">
                        <button type="button" className="remove" onClick={() => removeRow(r.id)} aria-label={`Remove ${r.name}`}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {hold && rows.some((r) => CATEGORIES[r.category].prepared) && (
          <p className="hold-note">{hold} Produce, bakery and packaged items from this kitchen can still go out.</p>
        )}
      </section>

      <aside className="ticket-col" aria-label="Donation ticket">
        <div className="ticket">
          <div className="ticket-head">
            <p className="ticket-title">Donation ticket</p>
            <p className="ticket-where">{location?.name}</p>
            <p className="ticket-when">Ready {formatReady(readyAt)}</p>
          </div>

          {summary && summary.lines.length > 0 ? (
            <ul className="ticket-lines">
              {summary.lines.map((l) => (
                <li key={l.itemId} className={`${l.heldBack ? "held" : ""} ${l.itemId === lastAdded ? "fresh" : ""}`}>
                  <span className="dot" style={{ background: CATEGORIES[l.category].dot }} aria-hidden="true" />
                  <span className="tl-name">
                    <span className="tl-item">{l.quantity} &times; {l.name}</span>
                    <span className="tl-sub">
                      {l.heldBack ? "Not donated" : `${usd.format(l.unitDeduction)} each`}
                    </span>
                  </span>
                  <span className="tl-amt">{l.heldBack ? "$0.00" : usd.format(l.deduction)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ticket-empty">Items you add show up here with their deduction.</p>
          )}

          <div className="ticket-total">
            <span>Deduction today</span>
            <output className="total-figure" aria-live="polite">{usd.format(summary?.totalDeduction ?? 0)}</output>
          </div>

          <dl className="ticket-facts">
            <div>
              <dt>Weight going out</dt>
              <dd>{lbs((summary?.totalPounds ?? 0) - (summary?.heldBackPounds ?? 0))}</dd>
            </div>
            {summary && summary.heldBackPounds > 0 && (
              <div>
                <dt>Held back</dt>
                <dd>{lbs(summary.heldBackPounds)}</dd>
              </div>
            )}
            <div>
              <dt title={marginalRateNote}>Estimated tax saved at {Math.round(tax.marginalRate * 100)}%</dt>
              <dd>{usd.format(summary?.taxSavings ?? 0)}</dd>
            </div>
            <div>
              <dt>{groupName} so far in {tax.taxYear}</dt>
              <dd>{usd0.format(ytdTax.ytdDeductions + (summary?.totalDeduction ?? 0))}</dd>
            </div>
            <div>
              <dt>Room left under the 15% cap</dt>
              <dd>{usd0.format(summary?.capRoomLeft ?? 0)}</dd>
            </div>
          </dl>

          <button type="button" className="btn btn-primary ticket-btn" onClick={logSurplus} disabled={rows.length === 0}>
            Log surplus
          </button>
          {logged && (
            <p className="logged" role="status">
              {logged}{" "}
              {loggedDate && <a href={`/dispatch?date=${loggedDate}`}>See the pickup plan</a>}
            </p>
          )}

          <p className="disclaimer">{disclaimer}</p>
        </div>
      </aside>
    </main>
  );
}

function round1(n: number) {
  return Math.round(n * 10) / 10;
}

function inspectionText(l: Restaurant): string {
  const i = l.inspection;
  if (!i) return "No inspection on file in DataSF";
  if (l.safety === "blocked") return `Closed by a health inspection in the last 12 months. Latest inspection: ${i.lastStatus}, ${i.lastDate}`;
  if (l.safety === "caution") return `Conditional pass on a health inspection in the last 12 months. Latest inspection: ${i.lastStatus}, ${i.lastDate}`;
  return `Passed health inspection, ${i.lastDate}`;
}
