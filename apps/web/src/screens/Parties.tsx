import { createParty, listParties, type Db, type Party } from '@diamond/services';
import { useEffect, useState, type FormEvent } from 'react';
import { Field, Problems } from '../ui.js';

const roles = (p: Party) =>
  [p.isSupplier && 'Supplier', p.isBuyer && 'Buyer', p.isBroker && 'Broker', p.isStaff && 'Staff'].filter(Boolean).join(', ');

const blank = { name: '', isSupplier: false, isBuyer: false, isBroker: false, isStaff: false, region: 'LOCAL', defaultCurrency: 'INR', phone: '' };

export function PartiesScreen({ db }: { db: Db }) {
  const [parties, setParties] = useState<Party[] | null>(null);
  const [form, setForm] = useState(blank);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  const load = () => listParties(db).then(setParties, setError);
  useEffect(() => {
    void load();
  }, [db]);

  async function add(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await createParty(db, { ...form, phone: form.phone.trim() || null });
      setForm(blank);
      await load();
    } catch (problem) {
      setError(problem);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="screen">
      <div className="screen-head">
        <h1>Parties</h1>
      </div>

      <form className="panel form-grid" onSubmit={add}>
        <h2>Add a party</h2>
        <Field label="Name" wide>
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        </Field>
        <fieldset className="field field-wide checks">
          <legend className="field-label">Deals with you as</legend>
          {([['isSupplier', 'Supplier'], ['isBuyer', 'Buyer'], ['isBroker', 'Broker'], ['isStaff', 'Staff']] as const).map(([key, label]) => (
            <label key={key}>
              <input type="checkbox" checked={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.checked })} /> {label}
            </label>
          ))}
        </fieldset>
        <Field label="Based">
          <select value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })}>
            <option value="LOCAL">India</option>
            <option value="OVERSEAS">Overseas</option>
          </select>
        </Field>
        <Field label="Usually settles in">
          <select value={form.defaultCurrency} onChange={(e) => setForm({ ...form, defaultCurrency: e.target.value })}>
            <option value="INR">INR</option>
            <option value="USD">USD</option>
          </select>
        </Field>
        <Field label="Phone">
          <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} inputMode="tel" />
        </Field>
        <div className="form-actions">
          <button className="button" disabled={saving}>
            Add party
          </button>
        </div>
        <Problems error={error} />
      </form>

      {parties && parties.length === 0 && <p className="empty">No parties yet. Add your suppliers, buyers and brokers above.</p>}
      {parties && parties.length > 0 && (
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Name</th>
                <th>Deals with you as</th>
                <th>Based</th>
                <th>Settles in</th>
                <th>Phone</th>
              </tr>
            </thead>
            <tbody>
              {parties.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{roles(p) || <span className="quiet">Not set</span>}</td>
                  <td>{p.region === 'LOCAL' ? 'India' : 'Overseas'}</td>
                  <td>{p.defaultCurrency}</td>
                  <td>{p.phone}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
