import { useEffect, useState } from "react";
import { api, R2Form, R2Settings } from "./api";
import { Icon } from "./Icon";

const EMPTY: R2Form = { accountId: "", accessKeyId: "", secretAccessKey: "", bucket: "", publicUrl: "", prefix: "notes", endpoint: "" };

export default function Settings({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [cur, setCur] = useState<R2Settings | null>(null);
  const [f, setF] = useState<R2Form>(EMPTY);
  const [adv, setAdv] = useState(false);
  const [busy, setBusy] = useState<"" | "test" | "save">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.getR2().then((r) => {
      setCur(r);
      setF({ accountId: r.accountId, accessKeyId: r.accessKeyId, secretAccessKey: "", bucket: r.bucket, publicUrl: r.publicUrl, prefix: r.prefix || "notes", endpoint: r.endpoint });
      setAdv(!!r.endpoint);
    }).catch((e) => setMsg({ ok: false, text: e.message }));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (k: keyof R2Form) => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); setMsg(null); };
  const field = (k: keyof R2Form, label: string, ph = "", help?: string, type = "text") => (
    <label className="field">
      <span>{label}</span>
      <input className="input mono" type={type} value={f[k]} placeholder={ph} onChange={set(k)} autoComplete="off" spellCheck={false} />
      {help && <small className="muted">{help}</small>}
    </label>
  );

  async function test() {
    setBusy("test"); setMsg(null);
    try { const r = await api.testR2(f); setMsg(r.ok ? { ok: true, text: "Connected — wrote and deleted a test file in your bucket." } : { ok: false, text: r.error || "Failed" }); }
    catch (e: any) { setMsg({ ok: false, text: e.message }); }
    setBusy("");
  }
  async function save() {
    setBusy("save"); setMsg(null);
    try { await api.saveR2(f); onSaved(); onClose(); } catch (e: any) { setMsg({ ok: false, text: e.message }); setBusy(""); }
  }
  async function clear() {
    if (!confirm("Remove the saved R2 settings? Files already uploaded stay in your bucket.")) return;
    try { await api.clearR2(); onSaved(); onClose(); } catch (e: any) { setMsg({ ok: false, text: e.message }); }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings" role="dialog" aria-modal="true" aria-label="Cloudflare R2 settings">
        <div className="modal-head"><strong>Cloudflare R2</strong><button className="icon-btn" onClick={onClose}><Icon name="x" /></button></div>
        <div className="pad col settings-body">
          <p className="muted small" style={{ margin: 0 }}>
            Images you add to notes upload straight to this bucket. Other files, and images added while R2 can't be reached, stay local until you use <b>Upload assets</b>.
            Create an API token in Cloudflare → R2 → <i>Manage API tokens</i> with <b>Object Read &amp; Write</b>, and make the bucket public (r2.dev URL or custom domain).
          </p>
          {cur?.source === "env" && <div className="note-box">Currently using values from the server's <code>.env</code> file. Saving here overrides them.</div>}
          {field("accountId", "Account ID", "32-character id", "Cloudflare dashboard → R2 → Overview (right side)")}
          {field("accessKeyId", "Access Key ID", "")}
          {field("secretAccessKey", "Secret Access Key", cur?.hasSecret ? "•••••••• saved — leave blank to keep" : "", undefined, "password")}
          {field("bucket", "Bucket name", "my-notes-assets")}
          {field("publicUrl", "Public URL", "https://assets.example.com", "Where the bucket is publicly served; used for the links written into your notes")}
          {field("prefix", "Folder in bucket", "notes", "Files go to <prefix>/<year-month>/<file>")}
          <button className="linklike" onClick={() => setAdv(!adv)}>{adv ? "▾" : "▸"} Advanced</button>
          {adv && field("endpoint", "Custom S3 endpoint", "https://…", "Leave empty for Cloudflare R2 (derived from the account ID)")}
          {msg && <div className={"msg " + (msg.ok ? "ok" : "bad")}>{msg.text}</div>}
        </div>
        <div className="note-box offline-note">
          <b>Offline</b> — your notes are kept on this device. New notes and edits made while disconnected sync when you're back.{" "}
          {window.isSecureContext
            ? (navigator.serviceWorker?.controller ? "The app itself also starts without a connection." : "Reload once to let the app itself work offline too.")
            : "To also start the app with no connection, open Reptar over HTTPS (e.g. `tailscale serve`) — see the README."}
        </div>
        <div className="pad row settings-foot">
          {cur?.source === "app" && <button className="btn danger" onClick={clear}>Remove</button>}
          <span className="grow" />
          <button className="btn" disabled={!!busy} onClick={test}>{busy === "test" ? "Testing…" : "Test connection"}</button>
          <button className="btn primary" disabled={!!busy} onClick={save}>{busy === "save" ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}
