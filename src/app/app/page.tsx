"use client";

import { useEffect, useState } from "react";
import { Activity, ArrowDownRight, ArrowUpRight, Bot, BookOpen, Check, ChevronDown, ChevronRight, CircleHelp, Clock3, FileText, Globe2, Headphones, LayoutDashboard, Link2, Menu, MessageCircle, MoreHorizontal, Paperclip, Plus, Search, Send, Settings2, ShieldCheck, Sparkles, UploadCloud, Users, WandSparkles, X } from "lucide-react";
import { cortexApi, type AgentConfig, type Conversation, type KnowledgeSource, type Message } from "@/lib/client/api";
import { WhatsAppEmbeddedSignup } from "@/components/whatsapp-embedded-signup";

type Section = "Overview" | "Conversations" | "Knowledge base" | "Your agent" | "WhatsApp setup" | "Settings";
const nav: { label: Section; icon: typeof LayoutDashboard }[] = [
  { label: "Overview", icon: LayoutDashboard }, { label: "Conversations", icon: MessageCircle }, { label: "Knowledge base", icon: BookOpen }, { label: "Your agent", icon: Bot }, { label: "WhatsApp setup", icon: Link2 }, { label: "Settings", icon: Settings2 },
];
const conversations = [
  { initials: "AK", name: "Aarav Kumar", time: "2m ago", message: "Do you offer custom plans?", tag: "New", color: "mint" },
  { initials: "SP", name: "Sara Patel", time: "18m ago", message: "Thanks, that helps a lot!", tag: "Resolved", color: "violet" },
  { initials: "RM", name: "Rohan Mehta", time: "1h ago", message: "Can I book a demo for Friday?", tag: "Needs review", color: "amber" },
];

export default function Home() {
  const [section, setSection] = useState<Section>("Overview");
  const [mobileNav, setMobileNav] = useState(false);
  const [agentOn, setAgentOn] = useState(false);
  const [agentName, setAgentName] = useState("Cortex Assistant");
  const [tone, setTone] = useState("Friendly & professional");
  const [instructions, setInstructions] = useState("You are a helpful assistant for my business. Be clear, friendly, and concise. If you don't know something, say so and offer to connect the person with me.");
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState("");
  const [toast, setToast] = useState("");
  const [showConnect, setShowConnect] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [phone, setPhone] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [workspaceName, setWorkspaceName] = useState("My workspace");
  const [testMessage, setTestMessage] = useState("Hi! Can you tell me about your services?");
  const [testReply, setTestReply] = useState("");
  const [testingAgent, setTestingAgent] = useState(false);
  const [knowledgeSources, setKnowledgeSources] = useState<KnowledgeSource[]>([]);
  const [conversationRows, setConversationRows] = useState<Conversation[]>([]);
  const [agentConfig, setAgentConfig] = useState<AgentConfig | null>(null);
  const [analytics, setAnalytics] = useState<{ totals: { conversationsStarted: number; peopleReached: number; aiRepliesSent: number }; conversations: { total: number; resolutionRate: number | null } } | null>(null);
  const [setupProgress, setSetupProgress] = useState({ completedSteps: 0, totalSteps: 4 });
  const [whatsappConnected, setWhatsappConnected] = useState(false);
  const [whatsappPlatform, setWhatsappPlatform] = useState<{ configured: boolean; embeddedSignupReady: boolean; webhookVerificationReady: boolean; missing: string[]; appId: string | null; configId: string | null; apiVersion: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [activeMessages, setActiveMessages] = useState<Message[]>([]);
  const [replyDraft, setReplyDraft] = useState("");

  useEffect(() => {
    let active = true;
    async function loadWorkspace() {
      try {
        const { workspaces } = await cortexApi.workspaces();
        const current = workspaces[0];
        if (!current) throw new Error("No workspace is available for this account.");
        const [detail, agent, stats, knowledge, conversations, whatsapp] = await Promise.all([
          cortexApi.workspace(current.id), cortexApi.agent(current.id), cortexApi.analytics(current.id),
          cortexApi.knowledge(current.id), cortexApi.conversations(current.id), cortexApi.whatsapp(current.id),
        ]);
        if (!active) return;
        setWorkspaceId(current.id);
        setWorkspaceName(current.name);
        setAgentConfig(agent.agent);
        setAgentName(agent.agent.name);
        setTone(agent.agent.toneLabel);
        setInstructions(agent.agent.instructions);
        setAgentOn(agent.agent.enabled);
        setAnalytics(stats);
        setKnowledgeSources(knowledge.sources);
        setConversationRows(conversations.conversations);
        setSetupProgress(detail.setup);
        setWhatsappConnected(Boolean(whatsapp.connection));
        setWhatsappPlatform(whatsapp.platform);
        setPhone(whatsapp.connection?.displayPhoneNumber || "");
      } catch (error) {
        if (active) notify(error instanceof Error ? error.message : "Could not load workspace data.");
      }
    }
    void loadWorkspace();
    return () => { active = false; };
  }, []);

  async function openConversation(item: Conversation) {
    if (!workspaceId) return;
    setActiveConversation(item);
    setReplyDraft("");
    try {
      const detail = await cortexApi.conversation(workspaceId, item.id);
      setActiveConversation(detail.conversation);
      setActiveMessages(detail.messages);
      await cortexApi.markRead(workspaceId, item.id);
      setConversationRows(rows => rows.map(row => row.id === item.id ? { ...row, unreadCount: 0 } : row));
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not open this conversation.");
    }
  }

  async function sendHumanReply() {
    if (!workspaceId || !activeConversation || !replyDraft.trim()) return;
    setSaving(true);
    try {
      const result = await cortexApi.sendReply(workspaceId, activeConversation.id, replyDraft.trim());
      setActiveMessages(messages => [...messages, result.message]);
      setReplyDraft("");
      setActiveConversation(current => current ? { ...current, aiEnabled: false } : current);
      const refreshed = await cortexApi.conversations(workspaceId);
      setConversationRows(refreshed.conversations);
      notify("Reply sent. AI is paused for this conversation.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not send the reply.");
    } finally { setSaving(false); }
  }

  async function toggleConversationAI() {
    if (!workspaceId || !activeConversation) return;
    try {
      const result = await cortexApi.setConversation(workspaceId, activeConversation.id, { aiEnabled: !activeConversation.aiEnabled });
      setActiveConversation(result.conversation);
      setConversationRows(rows => rows.map(row => row.id === result.conversation.id ? result.conversation : row));
      notify(result.conversation.aiEnabled ? "AI resumed for this conversation." : "AI paused for this conversation.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not update this conversation.");
    }
  }

  async function resolveConversation() {
    if (!workspaceId || !activeConversation) return;
    try {
      await cortexApi.setConversation(workspaceId, activeConversation.id, { status: "resolved" });
      setConversationRows(rows => rows.filter(row => row.id !== activeConversation.id));
      setActiveConversation(null);
      setActiveMessages([]);
      notify("Conversation resolved.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not resolve this conversation.");
    }
  }

  async function testAgent() {
    if (!workspaceId || !testMessage.trim()) return;
    setTestingAgent(true);
    setTestReply("");
    try {
      const result = await cortexApi.testAgent(workspaceId, testMessage.trim());
      setTestReply(result.reply);
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not test the agent.");
    } finally { setTestingAgent(false); }
  }

  async function disconnectWhatsApp() {
    if (!workspaceId || !window.confirm("Disconnect this WhatsApp number? The agent will be paused.")) return;
    setSaving(true);
    try {
      await cortexApi.disconnectWhatsApp(workspaceId);
      setWhatsappConnected(false);
      setPhone("");
      setAgentOn(false);
      notify("WhatsApp disconnected. Your agent has been paused.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not disconnect WhatsApp.");
    } finally { setSaving(false); }
  }

  async function saveWorkspace() {
    if (!workspaceId || !workspaceName.trim()) return;
    setSaving(true);
    try {
      const result = await cortexApi.updateWorkspace(workspaceId, { name: workspaceName.trim() });
      setWorkspaceName(result.workspace.name);
      notify("Workspace details saved.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not save workspace details.");
    } finally { setSaving(false); }
  }

  async function saveAgent() {
    if (!workspaceId) return;
    const toneMap: Record<string, AgentConfig["tone"]> = {
      "Friendly & professional": "friendly_professional",
      "Warm & conversational": "warm_conversational",
      "Clear & concise": "clear_concise",
      "Formal & informative": "formal_informative",
    };
    setSaving(true);
    try {
      const result = await cortexApi.updateAgent(workspaceId, {
        name: agentName.trim(), tone: toneMap[tone] || "friendly_professional", instructions,
      });
      setAgentConfig(result.agent);
      setAgentOn(result.agent.enabled);
      notify("Agent settings saved.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not save agent settings.");
    } finally { setSaving(false); }
  }

  async function toggleAgent() {
    if (!workspaceId) return;
    setSaving(true);
    try {
      const result = await cortexApi.updateAgent(workspaceId, { enabled: !agentOn });
      setAgentConfig(result.agent);
      setAgentOn(result.agent.enabled);
      notify(result.agent.enabled ? "Agent activated." : "Agent paused.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not update agent.");
    } finally { setSaving(false); }
  }

  async function addWebsite() {
    if (!workspaceId) return;
    const url = window.prompt("Enter a public website URL to import:");
    if (!url) return;
    setSaving(true);
    try {
      const result = await cortexApi.addUrl(workspaceId, url);
      setKnowledgeSources(items => [result.source, ...items]);
      setShowUpload(false);
      notify("Website added to your knowledge base.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not import that website.");
    } finally { setSaving(false); }
  }

  async function addTextKnowledge() {
    if (!workspaceId) return;
    const title = window.prompt("Give this knowledge source a title:");
    if (!title) return;
    const content = window.prompt("Paste approved business information or FAQs:");
    if (!content) return;
    setSaving(true);
    try {
      const result = await cortexApi.addText(workspaceId, title, content);
      setKnowledgeSources(items => [result.source, ...items]);
      setShowUpload(false);
      notify("Knowledge source added.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not add this source.");
    } finally { setSaving(false); }
  }

  async function deleteKnowledge(sourceId: string) {
    if (!workspaceId || !window.confirm("Delete this knowledge source?")) return;
    try {
      await cortexApi.deleteKnowledge(workspaceId, sourceId);
      setKnowledgeSources(items => items.filter(item => item.id !== sourceId));
      notify("Knowledge source deleted.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not delete this source.");
    }
  }

  function notify(message: string) { setToast(message); window.setTimeout(() => setToast(""), 2800); }
  function changeSection(next: Section) { setSection(next); setMobileNav(false); }

  return <main className="shell">
    <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`}>
      <div className="brand"><div className="brand-mark"><Sparkles size={19} strokeWidth={2.2}/></div><span>cortex<span className="brand-dot">.</span></span><button className="icon-btn close-nav" onClick={() => setMobileNav(false)} aria-label="Close menu"><X size={18}/></button></div>
      <div className="workspace-label">WORKSPACE</div>
      <button className="workspace-switch"><div className="workspace-avatar">S</div><span><b>Sam's workspace</b><small>Free workspace</small></span><ChevronDown size={15}/></button>
      <div className="nav-label">YOUR AGENT</div>
      <nav>{nav.map(({label, icon: Icon}) => <button key={label} onClick={() => changeSection(label)} className={`nav-item ${section === label ? "active" : ""}`}><Icon size={17}/><span>{label}</span>{label === "WhatsApp setup" && <i className="nav-indicator"/>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="help-card"><div className="help-icon"><CircleHelp size={17}/></div><b>New to Cortex?</b><p>Start with your assistant’s identity, then add trusted information and connect a channel.</p><button onClick={() => changeSection("Your agent")}>Set up your agent <ChevronRight size={14}/></button></div><div className="profile-row"><div className="profile-avatar">ST</div><span><b>Samarth Tiwari</b><small>Owner</small></span><MoreHorizontal size={18} className="muted-icon"/></div></div>
    </aside>
    {mobileNav && <button className="scrim" onClick={() => setMobileNav(false)} aria-label="Close navigation"/>}
    <section className="main-area">
      <header className="topbar"><div className="top-left"><button className="icon-btn mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu size={19}/></button><span className="crumb">Workspace</span><ChevronRight size={14} className="crumb-chevron"/><b>{section}</b></div><div className="top-actions"><div className="status-pill"><span className={agentOn ? "pulse-dot live" : "pulse-dot"}/>{agentOn ? "Agent active" : "Agent inactive"}</div><button className="icon-btn" aria-label="Help" onClick={() => notify("Help centre is coming soon.")}><CircleHelp size={18}/></button><div className="top-avatar">ST</div></div></header>
      <div className="content-wrap">
        {section === "Overview" && <>
          <div className="welcome-row"><div><div className="eyebrow"><span className="eyebrow-line"/> YOUR AI WORKSPACE</div><h1>Good afternoon, Samarth<span className="wave">✳</span></h1><p className="subheading">Your command centre for building, guiding and monitoring customer conversations.</p></div><button className="primary-btn" onClick={() => changeSection("Your agent")}><WandSparkles size={16}/> Configure agent</button></div>
          <div className="setup-banner"><div className="setup-symbol"><Sparkles size={21}/></div><div className="setup-copy"><b>A clear path from first setup to your first AI-powered conversation.</b><p>Set your agent’s identity, give it trusted knowledge and connect an official WhatsApp Business number.</p><div className="progress-track"><span style={{width:"0%"}}/></div><small>0 of 4 setup steps completed</small></div><button className="setup-cta" onClick={() => changeSection("WhatsApp setup")}>Continue setup <ChevronRight size={15}/></button></div>
          <div className="section-heading"><div><h2>Your workspace at a glance</h2><p>A live view of conversations, automation and customer reach—once your channel is connected.</p></div><span className="period-label"><Clock3 size={14}/> Last 7 days <ChevronDown size={14}/></span></div>
          <div className="stats-grid"><Stat icon={MessageCircle} label="Conversations" value={String(analytics?.conversations.total ?? 0)} note="All workspace conversations" /><Stat icon={Bot} label="AI replies sent" value={String(analytics?.totals.aiRepliesSent ?? 0)} note="Successful AI replies" /><Stat icon={Users} label="People reached" value={String(analytics?.totals.peopleReached ?? 0)} note="In the last 7 days" /><Stat icon={Activity} label="Resolution rate" value={analytics?.conversations.resolutionRate == null ? "—" : `${Math.round(analytics.conversations.resolutionRate * 100)}%`} note="Resolved conversations" /></div>
          <div className="dashboard-grid"><div className="panel activity-panel"><div className="panel-head"><div><h3>Conversation activity</h3><p>Understand incoming demand, response volume and how conversations are progressing.</p></div><button className="more-btn" onClick={() => changeSection("Conversations")}><MoreHorizontal size={19}/></button></div><div className="empty-chart"><div className="chart-grid"><span/><span/><span/><span/></div><div className="chart-center"><div className="chart-orbit orbit-one"/><div className="chart-orbit orbit-two"/><div className="chart-core"><MessageCircle size={21}/></div></div><b>Your conversation story starts here</b><p>Once your WhatsApp channel is connected, this space will show message volume and activity over time.</p><button className="text-btn" onClick={() => changeSection("WhatsApp setup")}>Connect WhatsApp <ArrowUpRight size={14}/></button></div></div>
            <div className="panel agent-panel"><div className="panel-head"><div><h3>Agent status</h3><p>Identity, readiness and connected resources.</p></div><span className={`status-tag ${agentOn ? "tag-live" : ""}`}>{agentOn ? "Active" : "Not active"}</span></div><div className="agent-preview"><div className="agent-orb"><Sparkles size={23}/></div><div><b>{agentName}</b><span>{agentOn ? "Ready to respond" : "Waiting for setup"}</span></div></div><div className="agent-detail"><span>Personality</span><b>{tone}</b></div><div className="agent-detail"><span>Knowledge sources</span><b>{knowledgeSources.length} sources</b></div><div className="agent-detail"><span>WhatsApp number</span><b className={whatsappConnected ? "" : "muted-value"}>{phone || "Not connected"}</b></div><button className="outline-btn full-btn" onClick={() => changeSection("Your agent")}>Manage your agent <ArrowUpRight size={15}/></button></div>
          </div>
          <div className="panel recent-panel"><div className="panel-head"><div><h3>Recent conversations</h3><p>A focused view of the latest conversations that need attention.</p></div><button className="subtle-btn" onClick={() => changeSection("Conversations")}>View all <ChevronRight size={14}/></button></div><div className="empty-row"><div className="empty-mini-icon"><MessageCircle size={18}/></div><div><b>No conversations yet</b><span>Once your WhatsApp number is connected, new chats will appear here.</span></div><button className="text-btn" onClick={() => changeSection("WhatsApp setup")}>Get connected <ArrowUpRight size={14}/></button></div></div>
          <div className="section-heading journey-heading"><div><h2>Build your Cortex workflow</h2><p>Three connected parts turn a blank workspace into a useful customer assistant.</p></div><span className="journey-label"><Sparkles size={13}/> GETTING STARTED</span></div>
          <div className="journey-grid">
            <button className="journey-card" onClick={() => changeSection("Your agent")}><span className="journey-number">01</span><span className="journey-icon"><Bot size={19}/></span><b>Shape your assistant</b><small>Choose its name, communication style and rules for when it should ask for help.</small><span className="journey-link">Set up identity <ArrowUpRight size={13}/></span></button>
            <button className="journey-card" onClick={() => changeSection("Knowledge base")}><span className="journey-number">02</span><span className="journey-icon"><BookOpen size={19}/></span><b>Give it trusted context</b><small>Add approved FAQs, service details and policies so answers are grounded in your information.</small><span className="journey-link">Add knowledge <ArrowUpRight size={13}/></span></button>
            <button className="journey-card" onClick={() => changeSection("WhatsApp setup")}><span className="journey-number">03</span><span className="journey-icon"><MessageCircle size={19}/></span><b>Connect your channel</b><small>Use Meta’s official WhatsApp Business Platform and review access before enabling messages.</small><span className="journey-link">Connect WhatsApp <ArrowUpRight size={13}/></span></button>
          </div>
          <div className="trust-strip"><div className="trust-icon"><ShieldCheck size={18}/></div><div><b>Designed for clear, controlled automation</b><p>Keep your instructions visible, use information you trust and retain a clear path to human support when a conversation needs it.</p></div><span className="trust-tag">HUMAN OVERSIGHT</span></div>
        </>}
        {section === "Conversations" && <PageTitle eyebrow="INBOX" title="Conversations" desc="A shared inbox for incoming questions, AI replies and conversations that need your attention." action={<button className="outline-btn" onClick={() => notify("Your inbox will be available after WhatsApp is connected.")}><Search size={15}/> Search inbox</button>}/>} 
        {section === "Conversations" && <div className="panel list-panel"><div className="panel-head"><div><h3>All conversations</h3><p>Open a chat to review messages and reply as a human.</p></div><span className="period-label">{conversationRows.length} conversations</span></div><div className="conversation-list">{conversationRows.length ? conversationRows.map(item => <div key={item.id} className="empty-row" role="button" tabIndex={0} onClick={() => void openConversation(item)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") void openConversation(item); }}><div className="empty-mini-icon"><MessageCircle size={18}/></div><div><b>{item.contact.name || item.contact.waId}</b><span>{item.lastMessagePreview || "No message preview"}</span></div><span className="period-label">{item.unreadCount ? `${item.unreadCount} unread` : item.status === "needs_human" ? "Needs attention" : item.status}</span></div>) : <div className="empty-state"><div className="empty-big"><MessageCircle size={25}/></div><h3>Your inbox is waiting</h3><p>New WhatsApp conversations will appear here once your number is connected.</p><button className="primary-btn" onClick={() => changeSection("WhatsApp setup")}>Set up WhatsApp <ChevronRight size={15}/></button></div>}{activeConversation && <div className="panel conversation-detail"><div className="panel-head"><div><h3>{activeConversation.contact.name || activeConversation.contact.waId}</h3><p>{activeConversation.contact.waId} · {activeConversation.status}</p></div><div><button className="subtle-btn" onClick={() => void toggleConversationAI()}>{activeConversation.aiEnabled ? "Pause AI" : "Resume AI"}</button><button className="subtle-btn" onClick={() => void resolveConversation()}>Resolve</button></div></div><div className="conversation-messages">{activeMessages.map(message => <div key={message.id} className={`bubble ${message.direction === "inbound" ? "incoming" : "outgoing"}`}><span>{message.body}</span><small>{message.role} · {message.status}</small></div>)}</div><div className="reply-composer"><textarea className="text-area" rows={3} value={replyDraft} onChange={event => setReplyDraft(event.target.value)} placeholder="Write a human reply…"/><button className="primary-btn" disabled={saving || !replyDraft.trim()} onClick={() => void sendHumanReply()}><Send size={15}/> Send reply</button></div></div>}</div></div>}
        {section === "Knowledge base" && <><PageTitle eyebrow="TEACH YOUR AGENT" title="Knowledge base" desc="Build a reliable source of truth for accurate, consistent answers." action={<button className="primary-btn" onClick={() => setShowUpload(true)}><Plus size={16}/> Add knowledge</button>}/><div className="knowledge-callout"><BookOpen size={19}/><div><b>Your agent can only answer from knowledge you provide.</b><p>Add approved business information, FAQs, documents or public website pages.</p></div></div><div className="panel list-panel"><div className="panel-head"><div><h3>Knowledge sources</h3><p>Information available to your agent.</p></div><span className="period-label">{knowledgeSources.length} sources</span></div>{knowledgeSources.length ? knowledgeSources.map(source => <div key={source.id} className="empty-row"><div className="empty-mini-icon"><BookOpen size={18}/></div><div><b>{source.title}</b><span>{source.type} · {source.status} · {source.chunkCount} chunks</span></div><button className="subtle-btn" onClick={() => void deleteKnowledge(source.id)}>Delete</button></div>) : <div className="empty-state"><div className="empty-big"><BookOpen size={25}/></div><h3>Start building your knowledge base</h3><p>Add text, FAQs, files or public website pages.</p><button className="primary-btn" onClick={() => setShowUpload(true)}><UploadCloud size={16}/> Add your first source</button></div>}</div></>}
        {section === "Your agent" && <><PageTitle eyebrow="AGENT SETTINGS" title="Make it sound like you." desc="Set the voice, boundaries and guidance your assistant should follow in every conversation." action={<button className={`primary-btn ${agentOn ? "btn-muted" : ""}`} onClick={() => void toggleAgent()}>{agentOn ? "Pause agent" : "Activate agent"}</button>}/><div className="settings-grid"><div className="panel form-panel"><div className="panel-head"><div><h3>Agent identity</h3><p>Give your assistant a name and a personality.</p></div><Bot size={19} className="panel-icon"/></div><label className="field-label">Agent name</label><input className="text-input" value={agentName} onChange={e => setAgentName(e.target.value)} maxLength={40}/><label className="field-label">Communication style</label><select className="text-input" value={tone} onChange={e => setTone(e.target.value)}><option>Friendly & professional</option><option>Warm & conversational</option><option>Clear & concise</option><option>Formal & informative</option></select><label className="field-label">Instructions</label><textarea className="text-area" value={instructions} onChange={e => setInstructions(e.target.value)} rows={7}/><div className="form-foot"><span>Be specific about your business, boundaries and when to hand off.</span><button className="primary-btn" onClick={() => void saveAgent()} disabled={saving}><Check size={15}/> {saving ? "Saving…" : "Save changes"}</button></div></div><div className="panel preview-panel"><div className="panel-head"><div><h3>Personality preview</h3><p>A glimpse of how your agent might respond.</p></div><Sparkles size={18} className="panel-icon"/></div><div className="preview-chat"><div className="preview-chat-top"><div className="preview-avatar"><Bot size={17}/></div><div><b>{agentName || "Your agent"}</b><span><i/> Preview mode</span></div></div><div className="chat-date">TODAY</div><div className="bubble incoming">Hi! I wanted to know a little more about your services.</div><div className="bubble outgoing">{tone.startsWith("Warm") ? "Hey there! Happy to help 😊 " : "Hello! Thanks for reaching out. "}I'd be glad to help. What would you like to know?</div><div className="preview-note"><ShieldCheck size={14}/> Preview only — no message has been sent.</div></div><div className="preview-tip"><Sparkles size={16}/><span><b>Pro tip</b> Add FAQs and business details to your knowledge base so responses are accurate, not just friendly.</span></div><div className="agent-test"><div className="panel-head"><div><h3>Test your agent</h3><p>Try a message against your saved instructions and knowledge. Nothing is sent to WhatsApp.</p></div></div><textarea className="text-area" rows={3} value={testMessage} onChange={event => setTestMessage(event.target.value)} placeholder="Type a message to test…"/><button className="primary-btn" disabled={testingAgent || !testMessage.trim()} onClick={() => void testAgent()}>{testingAgent ? "Generating…" : "Generate test reply"} <Sparkles size={15}/></button>{testReply && <div className="bubble outgoing test-result">{testReply}</div>}</div><div className="principles-card"><div className="principles-head"><ShieldCheck size={16}/><b>Response principles</b><span>YOUR RULES</span></div><div className="principle-row"><Check size={14}/><span>Be clear, useful and respectful.</span></div><div className="principle-row"><Check size={14}/><span>Never invent details or claim an action is complete when it is not.</span></div><div className="principle-row"><Check size={14}/><span>Ask for human help when a request is unclear or sensitive.</span></div></div></div></div></>}
        {section === "WhatsApp setup" && <><PageTitle eyebrow="CHANNEL CONNECTION" title="Bring Cortex to WhatsApp." desc="Link an official business channel, review permissions and decide which number your assistant will represent."/><div className="connect-layout"><div className="panel connect-main"><div className="whatsapp-icon"><MessageCircle size={26}/></div><span className="coming-tag">OFFICIAL WHATSAPP BUSINESS PLATFORM</span><h2>Connect your business number</h2><p>Link a number through Meta's official WhatsApp Business Platform. You'll stay in control of your account and can disconnect it at any time.</p><div className="connect-checks"><div><Check size={15}/> Verify your business number</div><div><Check size={15}/> Choose the number Cortex should answer on</div><div><Check size={15}/> Review permissions before connecting</div></div><button className="primary-btn" onClick={() => setShowConnect(true)}>{whatsappConnected ? "Reconnect number" : "Start connection"} <ArrowUpRight size={15}/></button>{whatsappConnected && <button className="subtle-btn" disabled={saving} onClick={() => void disconnectWhatsApp()}>Disconnect number</button>}<small className="secure-note"><ShieldCheck size={13}/> Secure connection via Meta. Setup requires a Meta Business account.</small></div><div className="panel side-note"><div className="side-note-icon"><ShieldCheck size={18}/></div><h3>Your number stays yours.</h3><p>Cortex uses the official platform and only requests the permissions needed to receive and reply to messages.</p><div className="side-note-line"/><b>Before you begin</b><ul><li>Access to your Meta Business account</li><li>A WhatsApp Business number</li><li>Permission to manage that number</li></ul><a href="https://developers.facebook.com/docs/whatsapp/cloud-api/" target="_blank" rel="noreferrer">Learn about WhatsApp Cloud API <ArrowUpRight size={13}/></a></div></div></>}
        {section === "Settings" && <><PageTitle eyebrow="WORKSPACE" title="Settings" desc="Keep your workspace details and account preferences organised."/><div className="panel form-panel narrow-panel"><h3>Workspace details</h3><label className="field-label">Workspace name</label><input className="text-input" value={workspaceName} onChange={event => setWorkspaceName(event.target.value)} maxLength={80}/><p className="subheading">Your sign-in email and password are managed by your secure account session.</p><button className="primary-btn save-settings" disabled={saving || !workspaceName.trim()} onClick={() => void saveWorkspace()}>{saving ? "Saving…" : "Save settings"}</button></div></>}
        <footer className="footer"><span>© 2026 Cortex AI</span><span><span className="footer-dot"/> Built for better conversations.</span><a href="mailto:support@cortex.ai">Need help?</a></footer>
      </div>
    </section>
    {showConnect && <Modal title="Connect WhatsApp Business" onClose={() => setShowConnect(false)}><div className="modal-symbol green"><MessageCircle size={23}/></div><p className="modal-desc">Continue securely with Meta to choose the WhatsApp Business account and phone number Cortex should manage.</p><div className="notice-box"><ShieldCheck size={17}/><span><b>Secure setup</b><br/>You approve access directly with Meta. Cortex exchanges the temporary signup code on the server and encrypts the saved token. Never paste an access token into this dashboard.</span></div><WhatsAppEmbeddedSignup workspaceId={workspaceId} appId={whatsappPlatform?.appId ?? null} configId={whatsappPlatform?.configId ?? null} apiVersion={whatsappPlatform?.apiVersion ?? "v23.0"} disabled={!whatsappPlatform?.embeddedSignupReady} onConnected={number => { setWhatsappConnected(true); setPhone(number); setShowConnect(false); notify("WhatsApp Business number connected."); }}/><small className="modal-footnote">{whatsappPlatform?.embeddedSignupReady ? "Meta signup is ready. Your selected business number will be verified before it is saved." : "Before signup can start, configure: " + (whatsappPlatform?.missing.join(", ") || "Meta app credentials and embedded signup configuration") + "."}</small></Modal>}
    {showUpload && <Modal title="Add a knowledge source" onClose={() => setShowUpload(false)}><p className="modal-desc">Add trusted information for your assistant. Text and website ingestion are connected to your workspace.</p><button className="upload-option" onClick={() => void addTextKnowledge()}><div className="upload-option-icon"><FileText size={19}/></div><span><b>Add text or FAQs</b><small>Paste approved business information</small></span><ChevronRight size={17}/></button><button className="upload-option" onClick={() => void addWebsite()}><div className="upload-option-icon"><Globe2 size={19}/></div><span><b>Import a website</b><small>Fetch and index a public URL</small></span><ChevronRight size={17}/></button><label className="upload-option"><div className="upload-option-icon"><UploadCloud size={19}/></div><span><b>Upload a document</b><small>PDF, DOCX, TXT, CSV, JSON or Markdown</small></span><input type="file" accept=".txt,.md,.markdown,.csv,.json,.pdf,.docx" style={{display:"none"}} onChange={async event => { const file = event.target.files?.[0]; if (!file || !workspaceId) return; try { const result = await cortexApi.uploadFile(workspaceId, file); setKnowledgeSources(items => [result.source, ...items]); setShowUpload(false); notify("Document uploaded and indexed."); } catch (error) { notify(error instanceof Error ? error.message : "Upload failed."); } finally { event.target.value = ""; } }}/><ChevronRight size={17}/></label></Modal>}
    {toast && <div className="toast"><Check size={16}/>{toast}</div>}
  </main>;
}

function Stat({icon: Icon, label, value, note}: {icon: typeof MessageCircle; label:string; value:string; note:string}) { return <div className="stat-card"><div className="stat-top"><span>{label}</span><div><Icon size={16}/></div></div><strong>{value}</strong><small>{note}</small></div>; }
function PageTitle({eyebrow,title,desc,action}: {eyebrow:string;title:string;desc:string;action?:React.ReactNode}) { return <div className="page-title-row"><div><div className="eyebrow"><span className="eyebrow-line"/>{eyebrow}</div><h1>{title}</h1><p className="subheading">{desc}</p></div>{action}</div>; }
function Modal({title,children,onClose}: {title:string;children:React.ReactNode;onClose:()=>void}) { return <div className="modal-backdrop" onMouseDown={e => {if(e.target === e.currentTarget) onClose();}}><div className="modal"><div className="modal-head"><h3>{title}</h3><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18}/></button></div>{children}</div></div>; }
