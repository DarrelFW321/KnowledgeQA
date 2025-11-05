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
import { Plus, Send, Upload, LinkIcon, X, FileText, ExternalLink, Trash2, Eye, MessageSquare, CheckCircle2, AlertCircle, Info } from "lucide-react";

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

interface WorkspaceData {
  messages: Message[];
  references: string[];
}

interface Toast {
  id: number;
  type: "success" | "error" | "info";
  title: string;
  message: string;
}

/* ---------- COMPONENT ---------- */
export default function Page() {
  const [input, setInput] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [health, setHealth] = useState("checking");

  const [workspaces, setWorkspaces] = useState<Record<string, WorkspaceData>>({
    Default: { messages: [], references: [] }
  });
  const [workspaceName, setWorkspaceName] = useState("");
  const [selectedWorkspace, setSelectedWorkspace] = useState("Default");

  const [urlInput, setUrlInput] = useState("");
  const [showUploadPanel, setShowUploadPanel] = useState(false);

  const [toasts, setToasts] = useState<Toast[]>([]);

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
  const [sessionId, setSessionId] = useState<string>("");

  // Get current workspace data
  const currentMessages = workspaces[selectedWorkspace]?.messages || [];
  const currentReferences = workspaces[selectedWorkspace]?.references || [];

  useEffect(() => {
    const id = `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    setSessionId(id);
  }, []);

  useEffect(() => {
    import('react-pdf').then((module) => {
      module.pdfjs.GlobalWorkerOptions.workerSrc = `//unpkg.com/pdfjs-dist@${module.pdfjs.version}/build/pdf.worker.min.mjs`;
    });
  }, []);

  useEffect(() => {
    const handleBeforeUnload = async () => {
      if (selectedWorkspace && sessionId) {
        try {
          await fetch(`${api}/cleanup`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              workspace_id: selectedWorkspace.toLowerCase(),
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

  /* ---------- Toast System ---------- */
  function showToast(type: "success" | "error" | "info", title: string, message: string) {
    const id = Date.now();
    setToasts(prev => [...prev, { id, type, title, message }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 4000);
  }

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
      const normalizedWorkspace = workspace.toLowerCase();
      const res = await fetch(`${api}/workspaces/${normalizedWorkspace}/references`);
      const json = await res.json();
      
      setWorkspaces(prev => ({
        ...prev,
        [workspace]: {
          ...prev[workspace],
          references: json
        }
      }));
    } catch (e) {
      console.error("Error loading references:", e);
    }
  }

  useEffect(() => {
    (async()=>{
      await checkHealth();
    })();
  }, []);

  async function createWorkspace() {
    if (!workspaceName.trim()) return;
    const newWs = workspaceName.trim();
    
    if (workspaces[newWs]) {
      showToast("error", "Workspace Exists", `A workspace named "${newWs}" already exists.`);
      return;
    }

    setWorkspaces(prev => ({
      ...prev,
      [newWs]: { messages: [], references: [] }
    }));
    setWorkspaceName("");
    setSelectedWorkspace(newWs);
    showToast("success", "Workspace Created", `Successfully created "${newWs}" workspace.`);
  }

  async function deleteWorkspace(workspace: string) {
    if (workspace === "Default") {
      showToast("error", "Cannot Delete", "The Default workspace cannot be deleted.");
      return;
    }

    if (!confirm(`Delete workspace "${workspace}" and all its data?`)) return;

    // Delete from backend
    try {
      await fetch(`${api}/cleanup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace_id: workspace.toLowerCase(),
          session_id: sessionId,
        }),
      });
    } catch (e) {
      console.error("Error deleting workspace:", e);
    }

    // Remove from state
    const newWorkspaces = { ...workspaces };
    delete newWorkspaces[workspace];
    setWorkspaces(newWorkspaces);

    // Switch to Default if current workspace was deleted
    if (selectedWorkspace === workspace) {
      setSelectedWorkspace("Default");
    }
    
    showToast("success", "Workspace Deleted", `"${workspace}" has been removed.`);
  }

  async function uploadPDF() {
    if (!file) {
      showToast("error", "No File Selected", "Please select a PDF file to upload.");
      return;
    }

    const fd = new FormData();
    fd.append("file", file);
    fd.append("workspace_id", selectedWorkspace.toLowerCase());
    fd.append("session_id", sessionId);

    setLoading(true);
    try {
      const res = await fetch(`${api}/upload`, { method: "POST", body: fd });
      const json = await res.json();

      showToast("success", "PDF Uploaded", `${json.pdf} processed with ${json.chunks} chunks in ${selectedWorkspace}.`);
      setFile(null);
      await loadReferences(selectedWorkspace);
    } catch (e) {
      showToast("error", "Upload Failed", `Error uploading PDF: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function addUrl() {
    if (!urlInput.trim()) {
      showToast("error", "No URL Provided", "Please enter a URL to ingest.");
      return;
    }

    setLoading(true);
    const fd = new FormData();
    fd.append("url", urlInput);
    fd.append("workspace_id", selectedWorkspace.toLowerCase());
    fd.append("session_id", sessionId);

    try {
      const res = await fetch(`${api}/ingest-url`, { method: "POST", body: fd });
      const json = await res.json();

      if (json.error) {
        showToast("error", "Ingestion Failed", json.error);
      } else {
        showToast("success", "URL Ingested", `Processed ${json.chunks} chunks from the provided URL.`);
        setUrlInput("");
        await loadReferences(selectedWorkspace);
      }
    } catch (e) {
      showToast("error", "Ingestion Failed", `Error ingesting URL: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function removeReference(refName: string) {
    if (!confirm(`Remove "${refName}" from references?`)) return;

    setLoading(true);
    try {
      const normalizedWorkspace = selectedWorkspace.toLowerCase();
      
      const url = new URL(
        `${api}/workspaces/${normalizedWorkspace}/references/${encodeURIComponent(refName)}`,
        window.location.origin
      );
      url.searchParams.append("session_id", sessionId);

      const res = await fetch(url.toString(), { method: "DELETE" });
      const json = await res.json();

      if (json.error) {
        showToast("error", "Deletion Failed", json.error);
      } else {
        showToast("success", "Reference Removed", `"${refName}" has been deleted from ${selectedWorkspace}.`);
        setWorkspaces(prev => ({
          ...prev,
          [selectedWorkspace]: {
            ...prev[selectedWorkspace],
            references: prev[selectedWorkspace].references.filter(r => r !== refName)
          }
        }));
      }
    } catch (e) {
      console.error("Error removing reference:", e);
      showToast("error", "Deletion Failed", `Error removing reference: ${e}`);
    } finally {
      setLoading(false);
    }
  }

  async function sendMessage() {
    if (!input.trim()) return;

    const userMessage = { role: "user", content: input } as Message;
    
    setWorkspaces(prev => ({
      ...prev,
      [selectedWorkspace]: {
        ...prev[selectedWorkspace],
        messages: [...prev[selectedWorkspace].messages, userMessage]
      }
    }));

    const fd = new FormData();
    fd.append("question", input);
    fd.append("workspace_id", selectedWorkspace.toLowerCase());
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

      setWorkspaces(prev => ({
        ...prev,
        [selectedWorkspace]: {
          ...prev[selectedWorkspace],
          messages: [...prev[selectedWorkspace].messages, botMessage]
        }
      }));
      setQueryForHighlight(input);
    } catch (e) {
      console.error("Error sending message:", e);
      const errorMessage: Message = {
        role: "assistant",
        content: `Error: ${e}`,
      };
      setWorkspaces(prev => ({
        ...prev,
        [selectedWorkspace]: {
          ...prev[selectedWorkspace],
          messages: [...prev[selectedWorkspace].messages, errorMessage]
        }
      }));
    } finally {
      setLoading(false);
    }
  }

  function highlight(text: string, query: string) {
    if (!query) return text;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(${escaped})`, "ig");
    return text.split(regex).map((part, i) =>
      regex.test(part) ? <mark key={i} className="bg-yellow-400 px-0.5">{part}</mark> : <span key={i}>{part}</span>
    );
  }

  function isUrl(ref: string): boolean {
    return ref.startsWith("http://") || ref.startsWith("https://");
  }

  /* ---------- UI ---------- */
  return (
    <div className="h-screen flex bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950">
      {/* Toast Container */}
      <div className="fixed top-4 right-4 z-[100] space-y-2 pointer-events-none">
        {toasts.map(toast => (
          <div
            key={toast.id}
            className="pointer-events-auto bg-slate-900 border border-slate-700 rounded-lg shadow-2xl p-4 min-w-[320px] max-w-md animate-in slide-in-from-right"
          >
            <div className="flex items-start gap-3">
              {toast.type === "success" && <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />}
              {toast.type === "error" && <AlertCircle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />}
              {toast.type === "info" && <Info className="w-5 h-5 text-blue-400 flex-shrink-0 mt-0.5" />}
              <div className="flex-1 min-w-0">
                <div className="font-medium text-slate-100 text-sm mb-0.5">{toast.title}</div>
                <div className="text-xs text-slate-400">{toast.message}</div>
              </div>
              <button
                onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
                className="text-slate-500 hover:text-slate-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Sidebar */}
      <div className="w-72 border-r border-slate-800 bg-slate-950 flex flex-col">
        {/* Logo & Status */}
        <div className="p-4 border-b border-slate-800">
          <div className="flex items-center justify-between mb-3">
            <h1 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-indigo-400" />
              KnowledgeBase Q&A
            </h1>
            <Badge variant={health === "ok" ? "success" : "destructive"} className="text-xs">
              {health === "checking" ? "Checking" : health === "ok" ? "Online" : "Offline"}
            </Badge>
          </div>
          
          {/* New Workspace */}
          <div className="flex gap-2">
            <Input
              placeholder="New workspace..."
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && createWorkspace()}
              disabled={loading}
              className="h-9 text-sm bg-slate-900 border-slate-800 text-slate-100 placeholder:text-slate-500"
            />
            <Button 
              onClick={createWorkspace} 
              disabled={loading || !workspaceName.trim()}
              size="sm"
              className="bg-indigo-600 hover:bg-indigo-700"
            >
              <Plus className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Workspace Tabs */}
        <div className="flex-1 overflow-y-auto p-2">
          <div className="text-xs font-medium text-slate-500 mb-2 px-2">
            WORKSPACES
          </div>
          {Object.keys(workspaces).map((w) => (
            <div key={w} className="group relative">
              <button
                onClick={() => setSelectedWorkspace(w)}
                className={`w-full text-left px-3 py-2.5 rounded-lg mb-1 transition-all text-sm font-medium ${
                  selectedWorkspace === w
                    ? "bg-indigo-950/50 text-indigo-300 border border-indigo-900/50"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-300"
                }`}
              >
                <div className="flex items-center gap-2 pr-6">
                  <div className={`w-2 h-2 rounded-full ${
                    selectedWorkspace === w ? "bg-indigo-400" : "bg-slate-600"
                  }`} />
                  {w}
                </div>
              </button>
              {w !== "Default" && (
                <button
                  onClick={() => deleteWorkspace(w)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <Trash2 className="w-3 h-3 text-red-400 hover:text-red-300" />
                </button>
              )}
            </div>
          ))}
        </div>

        {/* References Section */}
        <div className="border-t border-slate-800 p-3">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-slate-500">
              REFERENCES ({currentReferences.length})
            </span>
            <Button
              onClick={() => setShowUploadPanel(!showUploadPanel)}
              size="sm"
              variant="ghost"
              className="h-6 text-xs text-slate-400 hover:text-slate-200 hover:bg-slate-900"
            >
              <Plus className="w-3 h-3 mr-1" />
              Add
            </Button>
          </div>
          
          <div className="max-h-48 overflow-y-auto space-y-1">
            {currentReferences.map((ref) => (
              <div
                key={ref}
                className="flex items-center gap-2 p-2 rounded bg-slate-900 border border-slate-800 text-xs group hover:border-slate-700"
              >
                {isUrl(ref) ? (
                  <LinkIcon className="w-3 h-3 text-blue-400 flex-shrink-0" />
                ) : (
                  <FileText className="w-3 h-3 text-emerald-400 flex-shrink-0" />
                )}
                <span className="truncate flex-1 text-slate-300">
                  {ref}
                </span>
                <button
                  onClick={() =>
                    setOpenSource({
                      pdf: ref,
                      page: 0,
                      snippet: `View: ${ref}`,
                      type: isUrl(ref) ? "url" : "pdf",
                      url: isUrl(ref) ? ref : undefined,
                    })
                  }
                  className="opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <Eye className="w-3 h-3 text-slate-400 hover:text-slate-200" />
                </button>
                <button
                  onClick={() => removeReference(ref)}
                  disabled={loading}
                  className="opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  <Trash2 className="w-3 h-3 text-red-400 hover:text-red-300" />
                </button>
              </div>
            ))}
            {!currentReferences.length && (
              <div className="text-xs text-slate-600 italic text-center py-4">
                No references yet
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex flex-col">
        {/* Upload Panel */}
        {showUploadPanel && (
          <div className="border-b border-slate-800 bg-slate-950 p-4 ">
            <div className="max-w-3xl mx-auto space-y-3">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-medium text-slate-100">Add Knowledge</h3>
                <button onClick={() => setShowUploadPanel(false)}>
                  <X className="w-4 h-4 text-slate-500 hover:text-slate-300" />
                </button>
              </div>
              
              {/* URL Input */}
              <div className="flex gap-2">
                <div className="flex-1 relative">
                  <LinkIcon className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-600" />
                  <Input
                    type="url"
                    placeholder="https://example.com/article"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addUrl()}
                    disabled={loading}
                    className="pl-9 bg-slate-900 border-slate-800 text-slate-100 placeholder:text-slate-600"
                  />
                </div>
                <Button onClick={addUrl} disabled={loading} className="bg-blue-600 hover:bg-blue-700">
                  <LinkIcon className="w-4 h-4 mr-1" />
                  Add URL
                </Button>
              </div>

              {/* PDF Upload */}
              <div className="flex gap-2">
                <div className="flex flex-col gap-2 mb-4">
                  <div className="flex items-center gap-3">
                    
                    {/* Hidden actual input */}
                    <input
                      id="pdf-upload"
                      type="file"
                      accept="application/pdf"
                      onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                      disabled={loading}
                      className="hidden"
                    />

                    {/* Styled button */}
                    <label
                      htmlFor="pdf-upload"
                      className="cursor-pointer bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm
                                px-4 py-2 rounded-lg border border-slate-700 transition"
                    >
                      Choose File
                    </label>

                    {/* File name preview */}
                    <span className="text-slate-400 text-sm">
                      {file ? file.name : "No file chosen"}
                    </span>
                  </div>
                </div>
                <Button onClick={uploadPDF} disabled={loading || !file} className="bg-emerald-600 hover:bg-emerald-700">
                  <Upload className="w-4 h-4 mr-1" />
                  Upload PDF
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Chat Area */}
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto p-6 space-y-6">
            {currentMessages.length === 0 && (
              <div className="text-center py-12">
                <div className="w-16 h-16 bg-gradient-to-br from-indigo-600 to-indigo-800 rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <MessageSquare className="w-8 h-8 text-white" />
                </div>
                <h2 className="text-2xl font-semibold text-slate-100 mb-2">
                  How can I help you today?
                </h2>
                <p className="text-slate-500">
                  Ask questions about your knowledge base in <span className="text-indigo-400 font-medium">{selectedWorkspace}</span>
                </p>
              </div>
            )}

            {currentMessages.map((m, idx) => (
              <div key={idx} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[80%] ${m.role === "user" ? "order-2" : ""}`}>
                  <div
                    className={`rounded-2xl px-4 py-3 ${
                      m.role === "user"
                        ? "bg-gradient-to-br from-indigo-600 to-indigo-700 text-white"
                        : "bg-slate-900 text-slate-100 border border-slate-800"
                    }`}
                  >
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">{m.content}</p>
                  </div>

                  {m.sources && m.sources.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {m.sources.map((s) => (
                        <button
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
                          className="flex items-center gap-2 text-xs text-indigo-400 hover:text-indigo-300 hover:underline"
                        >
                          {s.type === "url" ? (
                            <ExternalLink className="w-3 h-3" />
                          ) : (
                            <FileText className="w-3 h-3" />
                          )}
                          <span>
                            Source {s.id + 1} • {s.pdf}{" "}
                            {s.type === "pdf" && `(page ${(s.page ?? 0) + 1})`}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex justify-start">
                <div className="bg-slate-900 border border-slate-800 rounded-2xl px-4 py-3">
                  <div className="flex items-center gap-2 text-slate-500 text-sm">
                    <div className="flex gap-1">
                      <div className="w-2 h-2 bg-slate-600 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
                      <div className="w-2 h-2 bg-slate-600 rounded-full animate-bounce" style={{ animationDelay: "150ms" }} />
                      <div className="w-2 h-2 bg-slate-600 rounded-full animate-bounce" style={{ animationDelay: "300ms" }} />
                    </div>
                    <span>Thinking...</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Input Area */}
        <div className="border-t border-slate-800 bg-slate-950 p-4">
          <div className="max-w-3xl mx-auto">
            <div className="flex gap-3 items-end">
              <div className="flex-1 relative">
                <Textarea
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  placeholder="Ask me anything..."
                  disabled={loading}
                  className="resize-none pr-12 bg-slate-900 border-slate-800 text-slate-100 placeholder:text-slate-600 rounded-xl min-h-[48px] max-h-32"
                />
              </div>
              <Button
                disabled={loading || !input.trim()}
                onClick={sendMessage}
                className="h-12 w-12 bg-indigo-600 hover:bg-indigo-700 rounded-xl"
              >
                <Send className="w-5 h-5" />
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Source Viewer Drawer */}
      {openSource && (
        <div className="fixed right-0 top-0 bottom-0 w-[500px] bg-slate-950 shadow-2xl border-l border-slate-800 flex flex-col z-50">
          <div className="flex items-center justify-between p-4 border-b border-slate-800">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              {openSource.type === "url" ? (
                <LinkIcon className="w-4 h-4 text-blue-400 flex-shrink-0" />
              ) : (
                <FileText className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              )}
              <span className="font-medium text-sm truncate text-slate-100">
                {openSource.pdf}
              </span>
            </div>
            <Button variant="ghost" onClick={() => setOpenSource(null)} size="sm" className="text-slate-500 hover:text-slate-300">
              <X className="w-4 h-4" />
            </Button>
          </div>

          {openSource.type === "pdf" ? (
            <div className="flex-1 overflow-auto bg-slate-900 p-4">
              <PDFDocument
                file={`${api}/pdf?workspace_id=${selectedWorkspace.toLowerCase()}&pdf=${encodeURIComponent(openSource.pdf || '')}`}
                loading={<div className="text-center py-8 text-slate-500">Loading PDF...</div>}
                error={<div className="text-center py-8 text-red-400">Failed to load PDF</div>}
              >
                <PDFPage
                  pageNumber={(openSource.page ?? 0) + 1}
                  width={468}
                  customTextRenderer={({ str }) => str}
                />
              </PDFDocument>
            </div>
          ) : (
            <div className="flex-1 flex flex-col">
              <iframe
                src={openSource.url}
                title="URL Viewer"
                className="flex-1 border-0 w-full"
                sandbox="allow-same-origin allow-scripts allow-popups allow-forms"
              />
              <div className="p-3 bg-slate-900 border-t border-slate-800">
                <a
                  href={openSource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-blue-400 hover:text-blue-300 flex items-center gap-1 break-all"
                >
                  <ExternalLink className="w-3 h-3 flex-shrink-0" />
                  <span className="truncate">{openSource.url}</span>
                </a>
              </div>
            </div>
          )}

          <div className="p-4 border-t border-slate-800 bg-slate-900">
            <div className="text-xs font-medium text-slate-500 mb-2">
              CITED SNIPPET
            </div>
            <div className="bg-yellow-900/20 border border-yellow-800/40 rounded-lg p-3 text-sm text-slate-200">
              {highlight(openSource.snippet || "", queryForHighlight)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}