import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  ChevronRight,
  MessageCircle,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import "./landing.css";

const features = [
  {
    icon: BookOpen,
    title: "Answers with your context",
    description: "Add business details, FAQs and approved documents so your assistant has useful information to work from.",
  },
  {
    icon: Users,
    title: "People stay in control",
    description: "Pause automation, reply yourself and resolve conversations from one shared inbox whenever a person should take over.",
  },
  {
    icon: MessageCircle,
    title: "Built around WhatsApp",
    description: "Connect an official WhatsApp Business number through Meta and manage its conversations in your Cortex workspace.",
  },
];

const steps = [
  ["01", "Create your workspace", "Sign up with your email and set up a workspace for your business."],
  ["02", "Teach your assistant", "Add the information it should use and define its tone and instructions."],
  ["03", "Connect and stay in control", "Link your WhatsApp Business number, review conversations and step in when needed."],
];

const faqs = [
  ["Do I need a WhatsApp Business account?", "Yes. Cortex connects through Meta's official WhatsApp Business Platform. You need access to a Meta Business account and an eligible business phone number."],
  ["Can I take over a conversation?", "Yes. You can send a human reply, pause the assistant for that conversation and resolve it from the inbox."],
  ["Where do the assistant's answers come from?", "Cortex can use the instructions and knowledge sources you add to the workspace. If the AI provider is unavailable, the system does not invent a reply and can hand the conversation over for human attention."],
];

export default function LandingPage() {
  return (
    <main className="marketing-shell">
      <header className="marketing-header">
        <Link href="/" className="marketing-brand" aria-label="Cortex home">
          <span className="marketing-brand-mark"><Sparkles size={18} /></span>
          cortex<span>.</span>
        </Link>
        <nav className="marketing-nav" aria-label="Main navigation">
          <a href="#features">Features</a>
          <a href="#how-it-works">How it works</a>
          <a href="#trust">Trust</a>
          <Link href="/app" className="marketing-login">Sign in</Link>
          <Link href="/app" className="marketing-nav-cta">Create workspace <ArrowRight size={15} /></Link>
        </nav>
      </header>

      <section className="marketing-hero">
        <div className="marketing-hero-copy">
          <div className="marketing-eyebrow"><span /> YOUR WHATSAPP AI WORKSPACE</div>
          <h1>Better conversations.<br /><em>More room to focus.</em></h1>
          <p className="marketing-lede">Cortex helps your business respond on WhatsApp with an AI assistant shaped by your knowledge, your instructions and your way of working.</p>
          <div className="marketing-actions">
            <Link href="/app" className="marketing-primary">Get started <ArrowRight size={17} /></Link>
            <a href="#how-it-works" className="marketing-secondary">See how it works <ChevronRight size={16} /></a>
          </div>
          <div className="marketing-proof"><ShieldCheck size={16} /><span>Official WhatsApp Business Platform integration</span><i /> <span>Human takeover always available</span></div>
        </div>

        <div className="marketing-visual">
          <div className="marketing-glow" />
          <div className="marketing-orbit orbit-a" />
          <div className="marketing-orbit orbit-b" />
          <div className="marketing-chat-card">
            <div className="marketing-chat-top">
              <div className="marketing-chat-avatar"><Bot size={18} /></div>
              <div><b>Cortex assistant</b><small><span /> Example conversation</small></div>
              <span className="marketing-live-tag">PREVIEW</span>
            </div>
            <div className="marketing-chat-date">A SIMPLE EXAMPLE</div>
            <div className="marketing-message customer-message">Do you offer custom plans?</div>
            <div className="marketing-message assistant-message">I can help with that. I’ll check the business details available to me and let you know what fits.</div>
            <div className="marketing-chat-foot"><ShieldCheck size={13} /> Uses the knowledge you provide</div>
          </div>
          <div className="marketing-float-card"><span><Check size={14} /></span><div><b>You stay in control</b><small>Take over at any time</small></div></div>
          <div className="marketing-float-dot"><Sparkles size={16} /></div>
        </div>
      </section>

      <section className="marketing-trust-row" id="trust">
        <div><ShieldCheck size={19} /><span><b>Workspace separation</b><small>Customer data stays scoped to its workspace.</small></span></div>
        <div><BookOpen size={19} /><span><b>Your knowledge, your rules</b><small>Guide the assistant with information you approve.</small></span></div>
        <div><Users size={19} /><span><b>Human-first handoff</b><small>Step into conversations whenever needed.</small></span></div>
      </section>

      <section className="marketing-section" id="features">
        <div className="marketing-section-heading">
          <div className="marketing-eyebrow"><span /> WHAT CORTEX DOES</div>
          <h2>Automation that works <em>with you.</em></h2>
          <p>Give repetitive questions a useful first response without giving up visibility or control.</p>
        </div>
        <div className="marketing-feature-grid">
          {features.map(({ icon: Icon, title, description }, index) => (
            <article className="marketing-feature" key={title}>
              <div className="marketing-feature-icon"><Icon size={20} /></div>
              <small className="marketing-index">0{index + 1}</small>
              <h3>{title}</h3>
              <p>{description}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="marketing-how" id="how-it-works">
        <div className="marketing-how-heading">
          <div className="marketing-eyebrow"><span /> GETTING STARTED</div>
          <h2>Three steps to a<br /><em>more helpful inbox.</em></h2>
          <p>Start with the basics. You can refine your assistant as your business and conversations evolve.</p>
          <Link href="/app" className="marketing-text-link">Set up your workspace <ArrowRight size={15} /></Link>
        </div>
        <div className="marketing-steps">
          {steps.map(([number, title, description]) => (
            <div className="marketing-step" key={number}>
              <span>{number}</span>
              <div><h3>{title}</h3><p>{description}</p></div>
            </div>
          ))}
        </div>
      </section>

      <section className="marketing-faq">
        <div className="marketing-section-heading">
          <div className="marketing-eyebrow"><span /> GOOD TO KNOW</div>
          <h2>Questions, <em>answered.</em></h2>
        </div>
        <div className="marketing-faq-list">
          {faqs.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}<ChevronRight size={17} /></summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="marketing-final-cta">
        <div className="marketing-cta-icon"><Sparkles size={22} /></div>
        <div><div className="marketing-eyebrow"><span /> YOUR NEXT CONVERSATION STARTS HERE</div><h2>Make space for the work <em>only you can do.</em></h2><p>Create a workspace and start shaping your WhatsApp assistant.</p></div>
        <Link href="/app" className="marketing-primary">Create your workspace <ArrowRight size={17} /></Link>
      </section>

      <footer className="marketing-footer">
        <Link href="/" className="marketing-brand"><span className="marketing-brand-mark"><Sparkles size={16} /></span>cortex<span>.</span></Link>
        <p>AI-assisted WhatsApp conversations, with people in control.</p>
        <span>© {new Date().getFullYear()} Cortex</span>
      </footer>
    </main>
  );
}
