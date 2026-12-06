"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BookOpen, Bookmark, Bot, ChevronDown, Fingerprint, FolderOpen, Layers3, LayoutGrid, ListFilter, PanelTop, Radio, ReceiptText, RefreshCw, Search } from "lucide-react";
import type { AgentTaskRecord, MarketplaceState, MarketPair, SellerRow } from "./types";
import AuditDrawer from "./AuditDrawer";
import ReceiptsDashboard from "./ReceiptsDashboard";
import "./research.css";

const publicGateway = (process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:3001").replace(/\/+$/, "");
const sections = [
  { name: "Overview", icon: LayoutGrid }, { name: "How it works", icon: BookOpen },
  { name: "Providers", icon: Layers3 }, { name: "Watchlist", icon: Bookmark },
  { name: "Decision log", icon: Activity }, { name: "DeFi agent", icon: Bot },
] as const;

const HOW_IT_WORKS_STEPS = [
  {
    title: "Sellers lock in predictions",
    body: "Before the forecast window starts, a seller posts a timestamped fingerprint of its prediction to Hedera. It reveals the prediction after the window closes. Receipts checks that it matches the original fingerprint.",
  },
  {
    title: "Receipts scores the calls",
    body: "Receipts compares the forecast with live opening and closing quotes. A provider’s 2 / 3 score means two correct calls in three scored rounds. Flat markets and missing benchmark quotes are excluded from directional accuracy.",
  },
  {
    title: "You set the trading rules",
    body: "Choose a market, budget, minimum accuracy, and approval threshold. The agent looks up its configured sellers by their .eth names and checks their records. If every seller fails, it stops before buying a signal.",
  },
  {
    title: "The agent buys a signal and can trade",
    body: "With an eligible seller and the required approval, the agent can spend up to 0.05 testnet HBAR for the forecast. It checks the gateway’s existing balances and swap limits before trading. Open the decision receipt to see what happened and follow the transaction links.",
  },
];
type Section = typeof sections[number]["name"];
type Profile = { saved: string[]; pair: MarketPair };
const initialProfile: Profile = { saved: [], pair: "ETH/USDC" };
function formatTime(value: string) {
  return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Gateway returned HTTP " + response.status);
  return response.json();
}
function pairStats(provider: SellerRow, pair: MarketPair) {
  const rounds = provider.history.filter(row => row.pair === pair);
  const graded = rounds.filter(row => ["WIN", "LOSS", "AUTO_LOSS_NO_REVEAL"].includes(row.verdict));
  return { rounds, graded, wins: graded.filter(row => row.verdict === "WIN").length };
}

export default function ResearchDesk() {
  const [section, setSection] = useState<Section>("Overview");
  const [profile, setProfile] = useState<Profile>(initialProfile);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState("");
  const gateway = publicGateway;
  const [market, setMarket] = useState<MarketplaceState | null>(null);
  const [tasks, setTasks] = useState<AgentTaskRecord[]>([]);
  const [inspection, setInspection] = useState<SellerRow | null>(null);
  const [error, setError] = useState("");
  const [taskError, setTaskError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [updated, setUpdated] = useState("");
  const [ensName, setEnsName] = useState("");
  const [ensResult, setEnsResult] = useState("");
  const [resolving, setResolving] = useState(false);
  async function resolveName(event: React.FormEvent) {
    event.preventDefault();
    setResolving(true);
    setEnsResult("");
    try {
      const response = await fetch(gateway + "/api/ens?name=" + encodeURIComponent(ensName.trim()), { cache: "no-store", signal: AbortSignal.timeout(20000) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Resolver unavailable.");
      setEnsResult([data.name, data.records["agent-endpoint"] || data.records["ai.endpoint"] || "No endpoint published", data.records["ai.reputationSource"] || "No reputation source published"].join(" · "));
    } catch (cause) { setEnsResult(cause instanceof Error ? cause.message : "Lookup failed."); }
    finally { setResolving(false); }
  }
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        const value = JSON.parse(localStorage.getItem("receipts.desk.v1") || "null");
        if (value && Array.isArray(value.saved) && ["HBAR/SAUCE", "ETH/USDC"].includes(value.pair)) {
          setProfile({ saved: value.saved, pair: value.pair });
        }
      } catch {
        /* Storage is optional in a private browser. */
      }
      setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (ready) try { localStorage.setItem("receipts.desk.v1", JSON.stringify(profile)); } catch { /* Session-only workspace. */ }
  }, [profile, ready]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort("timeout"), 45000);
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      setLoading(true);
      setError("");
      setTaskError(false);
    });
    Promise.allSettled([
      getJson<MarketplaceState>(gateway + "/api/marketplace", controller.signal),
      getJson<{ tasks: AgentTaskRecord[] }>(gateway + "/api/tasks", controller.signal),
    ]).then(([providers, decisions]) => {
      if (!current) return;
      if (providers.status === "fulfilled" && Array.isArray(providers.value.sellers)) {
        setMarket(providers.value);
        setUpdated(new Date().toISOString());
      } else { setMarket(null); setError("Provider evidence is unavailable from this gateway."); }
      if (decisions.status === "fulfilled" && Array.isArray(decisions.value.tasks)) {
        setTasks([...decisions.value.tasks].sort((a,b) => b.updatedAtIso.localeCompare(a.updatedAtIso)));
      } else { setTasks([]); setTaskError(true); }
      setLoading(false);
    });
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [gateway, refresh]);
  const go = useCallback((value: Section) => { setSection(value); setQuery(""); window.scrollTo(0,0); }, []);
  const savedKey = (provider: SellerRow) => gateway + "|" + provider.ensName;
  const saved = profile.saved.filter(key => key.startsWith(gateway + "|"));
  function toggle(provider: SellerRow) {
    const id = savedKey(provider);
    setProfile(prev => ({ ...prev, saved: prev.saved.includes(id) ? prev.saved.filter(item => item !== id) : [...prev.saved, id] }));
  }
  const sellers = market?.sellers ?? [];
  const visible = sellers.filter(s => (section !== "Watchlist" || saved.includes(savedKey(s))) && (s.displayName+" "+s.ensName).toLowerCase().includes(query.toLowerCase()));
  const rounds = sellers.flatMap(s => pairStats(s, profile.pair).rounds);
  const latest = [...rounds].sort((a,b)=>b.commitSequenceNumber-a.commitSequenceNumber)[0];
  const inDirectory = section === "Overview" || section === "Providers" || section === "Watchlist";
  return <div className="desk">
    <aside className="desk-rail">
      <button className="desk-brand" onClick={()=>go("Overview")}><ReceiptText size={29}/> Receipts</button>
      <div className="desk-nav"><small>Workspace</small>{sections.map(({name,icon:Icon})=><button key={name} aria-current={section===name ? "page":undefined} onClick={()=>go(name)}><Icon size={17}/>{name}{name==="Watchlist" && !!saved.length && <i>{saved.length}</i>}</button>)}</div>
      <div className="rail-bottom"><Fingerprint size={23}/><div><strong>Research desk</strong><small>Testnet evidence</small></div></div>
    </aside>
    <main className="desk-main">
      <header className="desk-bar">
        <span><PanelTop size={15}/> Research desk <b>/</b> {section}</span>
      </header>
      {section === "DeFi agent" ? (
        <ReceiptsDashboard gateway={gateway} pair={profile.pair}
          onPairChange={pair => setProfile(current => ({ ...current, pair }))}/>
      ) : <div className="desk-content">
      {section==="Overview" ? <div className="desk-hero"><div className="hero-copy"><div className="desk-overline"><span/> Signal intelligence</div><h1>Research desk<span>.</span></h1><p>Evaluate signal providers before giving an agent a budget.</p><button onClick={()=>go("Providers")}>Explore providers <ArrowRight size={16}/></button><button onClick={()=>go("DeFi agent")}>Open DeFi agent <ArrowRight size={16}/></button></div>
        <div className="receipt-art"><div className="receipt-back"/><div className="desk-ticket"><div><ReceiptText size={18}/><b>RECEIPTS</b><Fingerprint size={24}/></div><small>Forecast evidence</small><strong>{profile.pair}</strong><div className="ticket-rule"/><div><small>Commit</small><code>{latest ? "#"+latest.commitSequenceNumber : "—"}</code></div><div><small>Verdict</small><code>{latest?.verdict.replaceAll("_"," ") ?? "Awaiting evidence"}</code></div><div className="ticket-bars" aria-hidden="true"/></div></div>
      </div> : <div className="desk-page-title"><div className="desk-overline"><span/> Research workspace</div><h1>{section}<em>.</em></h1><p>{section==="How it works" ? "Follow a forecast from when a seller publishes it to when your agent decides whether to trade." : section==="Decision log" ? "Inspect recorded actions and follow their onchain evidence." : section==="Watchlist" ? "The providers you saved for closer evaluation." : "Compare directional calls for the market you trade."}</p></div>}
      {section==="Overview" && <div className="desk-metrics">{[[Layers3,"Providers",market?sellers.length:"—"],[Fingerprint,"Published calls",market?rounds.length:"—"],[Bookmark,"Saved providers",saved.length]].map(([Icon,label,value])=>{const MetricIcon=Icon as typeof Layers3;return <div key={String(label)}><MetricIcon size={18}/><small>{String(label)}</small><strong>{String(value)}</strong></div>})}</div>}
      {section === "Overview" && (
        <section className="desk-block">
          <div className="desk-heading">
            <h2>How Receipts works</h2>
            <button onClick={() => go("How it works")}>Read the guide <ArrowUpRight size={16}/></button>
          </div>
          <p className="desk-notice">Compare sellers’ past calls, set your spending limits, and see why the agent traded or stopped.</p>
        </section>
      )}
      {section === "How it works" && (
        <>
          <ol className="desk-guide-steps">
            {HOW_IT_WORKS_STEPS.map((step, index) => (
              <li key={step.title}>
                <span>{index + 1}</span>
                <div><h2>{step.title}</h2><p>{step.body}</p></div>
              </li>
            ))}
          </ol>
          <section className="desk-block">
            <div className="desk-heading"><h2>What would the agent buy?</h2></div>
            <p className="desk-guide-intro">For HBAR/SAUCE, UP means the seller expects HBAR to strengthen relative to SAUCE.</p>
            <div className="desk-table-wrap">
              <table>
                <thead><tr><th scope="col">Market</th><th scope="col">UP forecast</th><th scope="col">DOWN forecast</th></tr></thead>
                <tbody>
                  <tr><th scope="row">HBAR/SAUCE</th><td>Sell SAUCE → buy HBAR</td><td>Sell HBAR → buy SAUCE</td></tr>
                  <tr><th scope="row">ETH/USDC</th><td>Sell USDC → buy WETH</td><td>Sell ETH or WETH → buy USDC</td></tr>
                </tbody>
              </table>
            </div>
          </section>
          <section className="desk-block">
            <div className="desk-heading"><h2>Start with provider evidence</h2></div>
            <p className="desk-guide-intro">Compare the team-operated sellers and open a forecast to see its proof. If your market shows Unscored, collect a forecast round from the DeFi agent screen. A flat round stays unscored, and lowering the accuracy threshold cannot replace missing evidence.</p>
            <div className="desk-form desk-guide-actions">
              <button onClick={() => go("Providers")}>Browse providers <ArrowRight size={15}/></button>
              <button onClick={() => go("DeFi agent")}>Open DeFi agent <ArrowRight size={15}/></button>
            </div>
          </section>
        </>
      )}
      {inDirectory && <section className="desk-block"><div className="desk-heading"><div><div className="desk-overline"><span/> Provider directory</div><h2>{section==="Watchlist" ? "Saved providers" : "Provider evidence"}</h2></div><label className="desk-select"><ListFilter size={15}/><select aria-label="Market pair" value={profile.pair} onChange={e=>setProfile({...profile,pair:e.target.value as MarketPair})}><option>HBAR/SAUCE</option><option>ETH/USDC</option></select><ChevronDown size={13}/></label></div>
      <div className="desk-tools"><label><Search size={16}/><input placeholder="Find a provider or ENS name" aria-label="Search providers" value={query} onChange={e=>setQuery(e.target.value)}/></label><button onClick={()=>setRefresh(n=>n+1)} disabled={loading}><RefreshCw size={15}/>{loading?"Loading":"Refresh"}</button></div>
      <div className="desk-table-wrap"><table><thead><tr><th>Signal provider</th><th>Directional hits</th><th>Integrity</th><th>Watchlist</th></tr></thead><tbody>{visible.map(s=>{const stats=pairStats(s,profile.pair);return <tr key={s.sellerId}><td><button className="provider-link" onClick={()=>setInspection(s)}><span className="provider-mark"><Radio size={18}/></span><span><strong>{s.displayName}</strong><small>{s.ensName}</small></span></button></td><td>{stats.graded.length ? stats.wins+" / "+stats.graded.length : "Unscored"}</td><td>{s.cheatCount ? s.cheatCount+" flagged" : "No flags recorded"}</td><td><button aria-label={(saved.includes(savedKey(s))?"Remove from":"Add to")+" watchlist: "+s.displayName} aria-pressed={saved.includes(savedKey(s))} onClick={()=>toggle(s)}><Bookmark size={17} fill={saved.includes(savedKey(s))?"currentColor":"none"}/></button></td></tr>})}</tbody></table></div>
      {!visible.length && <div className="desk-empty"><FolderOpen size={25}/><strong>{loading ? "Fetching provider evidence" : error ? "Gateway unavailable" : section==="Watchlist" && !saved.length ? "Your watchlist is empty" : "No matching providers"}</strong><p>{loading ? "Reading published forecasts and ENS profiles." : error || (section==="Watchlist" ? "Save providers in the directory to compare them here." : "Try another search or refresh the directory.")}</p>{!loading && <button onClick={()=>error ? setRefresh(n=>n+1) : go("Providers")}>{error?"Retry connection":"Browse directory"} <ArrowRight size={14}/></button>}</div>}
      <footer><span>Team-operated providers · Testnet</span><span>{market && updated ? "Retrieved "+formatTime(updated) : "Gateway observations"}</span></footer></section>}
      {section==="Providers" && <section className="desk-block"><div className="desk-heading"><h2>Resolve a provider</h2></div><form className="desk-form" onSubmit={resolveName}><label>Sepolia ENS name<input value={ensName} onChange={e=>setEnsName(e.target.value)} required placeholder="Provider .eth name"/></label><button disabled={resolving}>{resolving?"Resolving…":"Look up records"} <ArrowRight size={15}/></button>{ensResult && <p role="status">{ensResult}</p>}</form></section>}
      {(section==="Overview" || section==="Decision log") && <section className="desk-block"><div className="desk-heading"><div><div className="desk-overline"><span/> Gateway activity</div><h2>Decision log</h2></div>{section==="Overview" && <button onClick={()=>go("Decision log")}>View all <ArrowUpRight size={16}/></button>}</div>{(section==="Overview"?tasks.slice(0,3):tasks).map(t=><details key={t.taskId} className="desk-event"><summary><ArrowDownRight size={18}/><span><strong>{t.operation.toLowerCase().replaceAll("_"," ")}</strong><small>{formatTime(t.updatedAtIso)}</small></span><b>{t.status.toLowerCase().replaceAll("_"," ")}</b></summary><p>{t.summary}</p>{t.steps.map((step,i)=><p key={i}>{step.detail} {step.txUrl && <a href={step.txUrl} target="_blank" rel="noreferrer">Evidence ↗</a>}</p>)}</details>)}{!tasks.length && <p className="desk-notice">{loading?"Fetching recorded decisions…":taskError?"Decision history unavailable.":"No decisions recorded on this gateway."}</p>}</section>}
    </div>}</main><AuditDrawer seller={inspection} onClose={()=>setInspection(null)}/></div>;
}
