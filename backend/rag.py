from qdrant_client import QdrantClient
from qdrant_client.models import Filter, FieldCondition, MatchValue
from sentence_transformers import SentenceTransformer, CrossEncoder
import requests, os, re
from dotenv import load_dotenv

load_dotenv()

QDRANT_URL = os.getenv("QDRANT_URL", "http://localhost:6333")
COLLECTION = "knowledge_docs"
EMBED_MODEL = os.getenv("EMBED_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
LLM_URL = os.getenv("LLM_URL", "http://localhost:11434/api/generate")
LLM_MODEL = os.getenv("LLM_MODEL", "llama3.2:3b")
TOP_K = int(os.getenv("TOP_K", 5))

embedder = SentenceTransformer(EMBED_MODEL)
reranker = CrossEncoder("cross-encoder/ms-marco-MiniLM-L-6-v2")
qdrant = QdrantClient(QDRANT_URL)

def query_rag(question, workspace_id, session_id=None):
    if not workspace_id:
        workspace_id = "default"

    q_embed = embedder.encode(question).tolist()
    
    filters = [
        FieldCondition(key="workspace_id", match=MatchValue(value=workspace_id))
    ]
    
    if session_id:
        filters.append(FieldCondition(key="session_id", match=MatchValue(value=session_id)))

    results = qdrant.search(
        collection_name=COLLECTION,
        query_vector=q_embed,
        limit=TOP_K,
        query_filter=Filter(must=filters)
    )
    

    if not results:
        return {"answer": "No matching context found. Please import a reference", "sources": []}
    
    pairs = [(question, r.payload["text"]) for r in results]

    # ✅ Cross-encoder scores
    scores = reranker.predict(pairs)
    
    # ✅ Sort results by score
    scored_results = sorted(zip(results, scores), key=lambda x: x[1], reverse=True)

    # ✅ Take top N final context
    rerank_top_k = min(5, len(scored_results))
    final_results = scored_results[:rerank_top_k]

    contexts = []
    sources = []

    for i, (point, score) in enumerate(final_results):
        text = point.payload["text"]
        pdf_name = point.payload.get("pdf_name", "")
        contexts.append(f"(S{i+1}) {text}")
        sources.append({
            "id": i,
            "snippet": text[:300],
            "pdf": pdf_name
        })

    context_str = "\n\n".join(contexts)

    prompt = f"""
You are a helpful assistant.

RULES:
- If the user is greeting or casual chatting (e.g., "hi", "hello", "how are you"), respond naturally. DO NOT mention documents or context rules.
- If the user asks something where the answer is in the documents, answer using ONLY the context below.
- If the user asks to summarize or explain the documents, summarize based ONLY on context.
- If the user asks a question unrelated to the documents, answer normally WITHOUT mentioning documents.
- If a question COULD be about documents but the context doesn't answer it, say: "I don't know from the uploaded documents."

Citation rules (only when answering from docs):
- Cite chunks like (S1), (S2)
- Do NOT invent details

Question: Explain {question}

Context:
{context_str}
"""

    response = requests.post(
        LLM_URL,
        json={
            "model": LLM_MODEL,
            "prompt": prompt,
            "temperature": 0.1,   # grounded answers
            "top_p": 0.9,
            "stream": False
        }
    ).json()

    raw = response.get("response","")

    # Extract citations like S1, S2, etc.
    citations = re.findall(r"S(\d+)", raw)
    citations = list(set(map(int, citations)))  # unique ints

    return {
        "answer": response.get("response", ""),
        "sources": [
            {
                "id": i,
                "snippet": r[0].payload.get("text", "")[:300],
                "pdf": r[0].payload.get("source_name"),
                "page": r[0].payload.get("page", 0),
                "type": r[0].payload.get("source_type", "pdf"),  # ✅ Add type
                "url": r[0].payload.get("source_url") if r[0].payload.get("source_type") == "url" else None  # ✅ Add URL
            }
            for i, r in enumerate(final_results)
        ]
    }