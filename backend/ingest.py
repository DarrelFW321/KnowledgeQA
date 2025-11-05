# ingest.py
from langchain_community.document_loaders import PyPDFLoader, WebBaseLoader
from langchain_text_splitters import RecursiveCharacterTextSplitter
from sentence_transformers import SentenceTransformer
from qdrant_client import QdrantClient
from qdrant_client.models import VectorParams, Distance
import uuid, os, time
from dotenv import load_dotenv

load_dotenv()

CHUNK_SIZE = int(os.getenv("CHUNK_SIZE", 800))
CHUNK_OVERLAP = int(os.getenv("CHUNK_OVERLAP", 200))
EMBED_MODEL = os.getenv("EMBED_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
QDRANT_URL = os.getenv("QDRANT_URL", "http://localhost:6333")
COLLECTION = "knowledge_docs"
UPLOAD_DIR = os.getenv("UPLOAD_DIR", "uploads")

embedder = SentenceTransformer(EMBED_MODEL)

qdrant = QdrantClient(
    host="qdrant",
    port=6333,
    prefer_grpc=False  # VERY IMPORTANT — disable grpc-only mode
)

def init_collection():
    collections = qdrant.get_collections().collections
    if any(c.name == COLLECTION for c in collections):
        return
    qdrant.create_collection(
        collection_name=COLLECTION,
        vectors_config=VectorParams(size=384, distance=Distance.COSINE)
    )

def load_pdf(path):
    loader = PyPDFLoader(path)
    return loader.load()

def load_url(url: str):
    """Load content from a URL using WebBaseLoader"""
    loader = WebBaseLoader(url)
    return loader.load()

def process_docs(docs):
    splitter = RecursiveCharacterTextSplitter(chunk_size=CHUNK_SIZE, chunk_overlap=CHUNK_OVERLAP)
    # LangChain Documents keep .metadata["page"] from PyPDFLoader
    return splitter.split_documents(docs)

def embed_store(chunks, workspace_id, source_name, source_type="pdf", source_url=None, session_id=None):
    """Store chunks with source type and session tracking"""
    workspace_id = str(workspace_id).strip()
    
    vectors = embedder.encode([c.page_content for c in chunks])

    points = []
    base_id = int(time.time() * 1000000)
    
    for idx, (v, c) in enumerate(zip(vectors, chunks)):
        page = c.metadata.get("page", 0) if source_type == "pdf" else 0
        points.append({
            "id": base_id + idx,
            "vector": v.tolist(),
            "payload": {
                "text": c.page_content,
                "workspace_id": workspace_id,
                "source_name": source_name,
                "source_type": source_type,
                "source_url": source_url,
                "page": int(page) if page is not None else 0,
                "session_id": session_id,  
            }
        })
    
    qdrant.upsert(collection_name=COLLECTION, points=points)
    print(f"✅ Stored {len(points)} chunks from {source_name} (session: {session_id})")
