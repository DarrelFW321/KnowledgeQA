"use client";

import dynamic from "next/dynamic";
const PDFDocument = dynamic(() => import("react-pdf").then(m => m.Document), { ssr: false });
const PDFPage = dynamic(() => import("react-pdf").then(m => m.Page), { ssr: false });

import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

/* ---------- TYPES ---------- */
interface Source {
  id: number;
  snippet: string;
  pdf?: string;
  page?: number;
  type?: "pdf" | "url";
  url?: string;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
}

/* ---------- COMPONENT ---------- */
export default function Page() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [health, setHealth] = useState("checking");

  const [workspaces, setWorkspaces] = useState(["default"]);
  const [workspaceName, setWorkspaceName] = useState("");
  const [selectedWorkspace, setSelectedWorkspace] = useState("default");
  const [references, setReferences] = useState<string[]>([]);

  const [urlInput, setUrlInput] = useState("");

  /* PDF viewer state */
  const [openSource, setOpenSource] = useState<{
    pdf?: string;
    page?: number;
    snippet?: string;
    type?: "pdf" | "url";
    url?: string;
  } | null>(null);
  const [queryForHighlight, setQueryForHighlight] = useState("");

  const api = process.env.NEXT_PUBLIC_API_URL;

  // ✅ Session ID to track tab uniqueness
  const [sessionId, setSessionId] = useState<string>("");

  useEffect(() => {
    // Generate unique session ID for this tab
    const id = `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    setSessionId(id);
  }, []);

  // ✅ Updated worker setup using react-pdf's pdfjs
  useEffect(() => {
    import('react-pdf').then((module) => {
      module.pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${module.pdfjs.version}/build/pdf.worker.min.mjs`;
    });
  }, []);

  // ✅ Cleanup on page unload (delete workspace and all data)
  useEffect(() => {
    const handleBeforeUnload = async () => {
      if (selectedWorkspace && sessionId) {
        try {
          await fetch(`${api}/cleanup`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              workspace_id: selectedWorkspace,
              session_id: sessionId,
            }),
          });
        } catch (e) {
          console.error("Error cleaning up:", e);
        }
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [selectedWorkspace, sessionId, api]);

  /* ---------- API Calls ---------- */
  async function checkHealth() {
    try {
      const res = await fetch(`${api}/llm-health`);
      const json = await res.json();
      setHealth(json.status);
    } catch {
      setHealth("down");
    }
  }

  async function loadReferences(workspace: string) {
    try {
      const res = await fetch(`${api}/workspaces/${workspace}/references`);
      const json = await res.json();
      setReferences(json);
    } catch (e) {
      console.error("Error loading references:", e);
    }
  }

  async function loadWorkspaces() {
    try {
      const res = await fetch(`${api}/workspaces`);
      const json = await res.json();

      const ws = json.length ? json : ["default"];
      setWorkspaces(ws);

      if (selectedWorkspace && !ws.includes(selectedWorkspace)) {
        setSelectedWorkspace("default");
      }
    } catch (e) {
      console.error("Error loading workspaces:", e);
    }
  }

  useEffect(() => {
    // On mount, always start with default workspace
    (async()=>{
      await checkHealth();
      setSelectedWorkspace("default");
      setMessages([]);
      setReferences([]);
    })();
  }, []);

  async function createWorkspace() {
    if (!workspaceName.trim()) return;
    const newWs = workspaceName.trim();
    
    setWorkspaces((w) => [...w, newWs]);
    setWorkspaceName("");
    setReferences([]);
    setMessages([]);
    
    setSelectedWorkspace(newWs);
  }

  async function uploadPDF() {
    if (!file) return alert("Upload a PDF first.");

    const fd = new FormData();
    fd.append("file", file);
    fd.append("workspace_id", selectedWorkspace);
    fd.append("session_id", sessionId);

    setLoading(true);
    try {
      const res = await fetch(`${api}/upload`, { method: "POST", body: fd });
      const json = await res.json();

      alert(`✅ Uploaded to ${selectedWorkspace}\n📄 File: ${json.pdf}\n🧩 Chunks: ${json.chunks}`);
      setFile(null);
      // ✅ FIXED: Don't reload workspaces, just reload references
      await loadReferences(selectedWorkspace);
    } catch (e) {
      alert(`❌ Error uploading PDF: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function addUrl() {
    if (!urlInput.trim()) return alert("Enter a URL first.");

    setLoading(true);
    const fd = new FormData();
    fd.append("url", urlInput);
    fd.append("workspace_id", selectedWorkspace);
    fd.append("session_id", sessionId);

    try {
      const res = await fetch(`${api}/ingest-url`, { method: "POST", body: fd });
      const json = await res.json();

      if (json.error) {
        alert(`❌ Error: ${json.error}`);
      } else {
        alert(`✅ Ingested URL\n🔗 ${urlInput}\n🧩 Chunks: ${json.chunks}`);
        setUrlInput("");
        // ✅ FIXED: Don't reload workspaces, just reload references
        await loadReferences(selectedWorkspace);
      }
    } catch (e) {
      alert(`❌ Error ingesting URL: ${e}`);
    } finally {
      setLoading(false);
    }
  }
  async function removeReference(refName: string) {
    if (!confirm(`Remove "${refName}" from references?`)) return;

    setLoading(true);
    try {
      const url = new URL(
        `${api}/workspaces/${selectedWorkspace}/references/${encodeURIComponent(refName)}`,
        window.location.origin
      );
      url.searchParams.append("session_id", sessionId);

      const res = await fetch(url.toString(), { method: "DELETE" });
      const json = await res.json();

      if (json.error) {
        alert(`❌ Error: ${json.error}`);
      } else {
        alert(`✅ Reference removed`);
        // ✅ FIXED: Update UI immediately
        setReferences((prev) => prev.filter((r) => r !== refName));
      }
    } catch (e) {
      console.error("Error removing reference:", e);
      alert(`❌ Error removing reference: ${e}`);
    } finally {
      setLoading(false);
    }
  }


  async function sendMessage() {
    if (!input.trim()) return;

    const userMessage = { role: "user", content: input } as Message;
    setMessages((m) => [...m, userMessage]);

    const fd = new FormData();
    fd.append("question", input);
    fd.append("workspace_id", selectedWorkspace);
    fd.append("session_id", sessionId)

    setInput("");
    setLoading(true);

    try {
      const res = await fetch(`${api}/query`, { method: "POST", body: fd });
      const json = await res.json();

      const botMessage: Message = {
        role: "assistant",
        content: json.answer || "No answer.",
        sources: json.sources || [],
      };

      setMessages((m) => [...m, botMessage]);
      setQueryForHighlight(input);
    } catch (e) {
      console.error("Error sending message:", e);
      const errorMessage: Message = {
        role: "assistant",
        content: `❌ Error: ${e}`,
      };
      setMessages((m) => [...m, errorMessage]);
    } finally {
      setLoading(false);
    }
  }

  function highlight(text: string, query: string) {
    if (!query) return text;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(${escaped})`, "ig");
    return text.split(regex).map((part, i) =>
      regex.test(part) ? <mark key={i}>{part}</mark> : <span key={i}>{part}</span>
    );
  }

  function isUrl(ref: string): boolean {
    return ref.startsWith("http://") || ref.startsWith("https://");
  }

  /* ---------- UI ---------- */
  return (
    <div className="h-screen flex flex-col max-w-2xl mx-auto p-4 gap-4">
      {/* Header */}
      <div className="flex justify-between items-center">
        <h1 className="text-xl font-bold">📚 AI Workspace RAG Assistant</h1>
        <Badge variant={health === "ok" ? "success" : "destructive"}>
          {health === "checking" ? "⏳ Checking..." : health === "ok" ? "✅ LLM Online" : "❌ LLM Offline"}
        </Badge>
      </div>

      {/* Workspace */}
      <div className="flex gap-2">
        <select
          value={selectedWorkspace}
          onChange={(e) => {
            setSelectedWorkspace(e.target.value);
          }}
          className="border p-2 rounded flex-1"
          disabled={loading}
        >
          {workspaces.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>

        <Input
          placeholder="New workspace"
          value={workspaceName}
          onChange={(e) => setWorkspaceName(e.target.value)}
          disabled={loading}
        />
        <Button onClick={createWorkspace} disabled={loading}>
          + Add
        </Button>
      </div>

      {/* References */}
      <div className="text-sm text-gray-600">
        <strong>📚 References:</strong>
        <ul className="ml-4 space-y-1 max-h-32 overflow-y-auto">
          {references.map((ref) => (
            <li key={ref} className="flex justify-between items-center text-xs gap-2">
              <span className="truncate flex-1">
                {isUrl(ref) ? "🔗 " : "📄 "}
                {ref}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setOpenSource({
                    pdf: ref,
                    page: 0,
                    snippet: `View: ${ref}`,
                    type: isUrl(ref) ? "url" : "pdf",
                    url: isUrl(ref) ? ref : undefined,
                  })
                }
                className="text-xs whitespace-nowrap"
                disabled={loading}
              >
                👁️
              </Button>
              {/* ✅ NEW: Remove button */}
              <Button
                size="sm"
                variant="destructive"
                onClick={() => removeReference(ref)}
                className="text-xs h-6 px-2"
                disabled={loading}
              >
                ✕
              </Button>
            </li>
          ))}
          {!references.length && <li className="italic text-gray-400">None yet</li>}
        </ul>
      </div>

      {/* URL Input */}
      <div className="flex gap-2">
        <Input
          type="url"
          placeholder="Enter URL to ingest"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          disabled={loading}
        />
        <Button onClick={addUrl} disabled={loading}>
          {loading ? "⏳" : "➕"} Add URL
        </Button>
      </div>

      {/* PDF Upload */}
      <div className="flex gap-2">
        <Input
          type="file"
          accept="application/pdf"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          disabled={loading}
        />
        <Button onClick={uploadPDF} disabled={loading || !file}>
          {loading ? "⏳" : "📤"} Upload PDF
        </Button>
      </div>

      {/* PDF/URL Viewer Drawer */}
      {openSource && (
        <div className="fixed right-4 bottom-4 top-16 w-[480px] bg-white dark:bg-neutral-900 shadow-2xl border rounded-xl p-3 z-50 flex flex-col">
          <div className="flex items-center justify-between mb-2">
            <div className="font-semibold text-sm truncate">
              {openSource.type === "url" ? "🔗" : "📄"} {openSource.pdf}
            </div>
            <Button variant="secondary" onClick={() => setOpenSource(null)} size="sm">
              Close
            </Button>
          </div>

          {openSource.type === "pdf" ? (
            <div className="flex-1 overflow-auto border rounded mb-2">
              <PDFDocument
                file={`${api}/pdf?workspace_id=${String(selectedWorkspace)}&pdf=${encodeURIComponent(openSource.pdf || '')}`}
                loading="Loading PDF..."
                error="Failed to load PDF"
              >
                <PDFPage
                  pageNumber={(openSource.page ?? 0) + 1}
                  width={440}
                  customTextRenderer={({ str }) => str}
                />
              </PDFDocument>
            </div>
          ) : (
            <div className="flex-1 overflow-auto border rounded mb-2 bg-gray-100 dark:bg-gray-800 flex flex-col">
              <iframe
                src={openSource.url}
                title="URL Viewer"
                className="flex-1 border-0 w-full"
                sandbox="allow-same-origin allow-scripts allow-popups allow-forms"
              />
              <div className="p-2 bg-white dark:bg-gray-900 border-t text-xs text-gray-600">
                <a
                  href={openSource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline break-all"
                >
                  🔗 Open in new tab: {openSource.url}
                </a>
              </div>
            </div>
          )}

          <div className="text-xs p-2 border rounded max-h-40 overflow-auto">
            <div className="font-semibold mb-1">Cited snippet:</div>
            <div className="bg-yellow-100 p-2 rounded">
              {highlight(openSource.snippet || "", queryForHighlight)}
            </div>
          </div>
        </div>
      )}

      {/* Chat */}
      <div className="flex-1 overflow-y-auto space-y-2 p-3 border rounded-md bg-gray-50 dark:bg-neutral-800">
        {messages.map((m, idx) => (
          <div key={idx}>
            <div
              className={`p-2 rounded-md whitespace-pre-wrap text-sm ${
                m.role === "user"
                  ? "ml-auto bg-blue-500 text-white max-w-xs"
                  : "bg-gray-200 dark:bg-gray-700 max-w-lg"
              }`}
            >
              {m.content}
            </div>

            {m.sources && m.sources.length > 0 && (
              <div className="space-y-1">
                {m.sources.map((s) => (
                  <div
                    key={s.id}
                    onClick={() =>
                      setOpenSource({
                        pdf: s.pdf,
                        page: s.page,
                        snippet: s.snippet,
                        type: s.type || "pdf",
                        url: s.url,
                      })
                    }
                    className="text-xs text-purple-600 cursor-pointer hover:underline ml-2"
                  >
                    {s.type === "url" ? "🔗" : "📎"} S{s.id + 1} • {s.pdf}{" "}
                    {s.type === "pdf" && `(p.${(s.page ?? 0) + 1})`}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
        {loading && <div className="italic text-gray-500 text-sm">⏳ Thinking...</div>}
      </div>

      {/* Input */}
      <div className="flex gap-2">
        <Textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask something..."
          disabled={loading}
          className="resize-none"
        />
        <Button disabled={loading || !input.trim()} onClick={sendMessage}>
          Send
        </Button>
      </div>
    </div>
  );
}
