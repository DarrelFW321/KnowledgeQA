from fastapi import FastAPI, File, UploadFile, Form, Query
from fastapi.middleware.cors import CORSMiddleware
from ingest import init_collection, load_pdf, load_url, process_docs, embed_store
from rag import query_rag
from qdrant_client.models import PointIdsList
from urllib.parse import unquote
import shutil, os, time
from qdrant_client import QdrantClient
from fastapi.responses import FileResponse, JSONResponse
from qdrant_client.models import Filter as QFilter, FieldCondition, MatchValue

app = FastAPI(title="AI Knowledge Assistant")
qdrant = QdrantClient(
    host="qdrant",
    port=6333,
    prefer_grpc=False  # VERY IMPORTANT — disable grpc-only mode
)

UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], allow_methods=["*"], allow_headers=["*"]
)

@app.on_event("startup")
def startup_event():
    # Retry Qdrant connection
    for i in range(10):
        try:
            qdrant.get_collections()
            print("✅ Qdrant ready")
            break
        except Exception as e:
            print(f"⏳ Waiting for Qdrant… {i}/10")
            time.sleep(2)
    else:
        raise RuntimeError("❌ Qdrant did not become ready. Check docker logs")

    init_collection()

@app.get("/llm-health")
def llm_health():
    try:
        import requests
        requests.get("http://localhost:11434")
        return {"status": "ok"}
    except:
        return {"status": "down"}

@app.get("/workspaces")
def get_workspaces():
    try:
        points, _ = qdrant.scroll(collection_name="knowledge_docs", limit=1000)
        workspaces = {p.payload.get("workspace_id") for p in points if p.payload.get("workspace_id")}
        return sorted(workspaces) if workspaces else ["default"]
    except Exception as e:
        print(f"Error getting workspaces: {e}")
        return ["default"]

@app.post("/upload")
async def upload_pdf(workspace_id: str = Form(...), file: UploadFile = File(...), session_id: str = Form(None)):
    workspace_id = str(workspace_id).strip().lower()
    session_id = str(session_id).strip() if session_id else None
    
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    
    # Create workspace-specific filename to allow duplicates across workspaces
    # Format: workspace__filename to keep files isolated
    workspace_filename = f"{workspace_id}__{file.filename}"
    save_path = os.path.join(UPLOAD_DIR, workspace_filename)
    
    with open(save_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    docs = load_pdf(save_path)
    chunks = process_docs(docs)
    
    # Store with original filename for display, but workspace-specific path
    embed_store(chunks, workspace_id, file.filename, source_type="pdf", source_url=save_path, session_id=session_id)
    
    return {
        "message": "PDF processed",
        "pdf": file.filename,
        "chunks": len(chunks)
    }

@app.post("/ingest-url")
async def ingest_url(url: str = Form(...), workspace_id: str = Form(...), session_id: str = Form(None)):
    """Ingest content from a URL - allows same URL in different workspaces"""
    workspace_id = str(workspace_id).strip().lower()
    session_id = str(session_id).strip() if session_id else None
    
    try:
        docs = load_url(url)
        chunks = process_docs(docs)
        
        # URLs can be duplicated across workspaces - workspace_id in embed keeps them separate
        embed_store(chunks, workspace_id, url, source_type="url", source_url=url, session_id=session_id)
        
        return {
            "message": "URL processed",
            "url": url,
            "chunks": len(chunks)
        }
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=400)

@app.get("/workspaces/{workspace_id}/references")
def get_workspace_references(workspace_id: str):
    """Get all references (PDFs + URLs) for a workspace"""
    workspace_id = str(workspace_id).strip().lower()
    try:
        points, _ = qdrant.scroll(
            collection_name="knowledge_docs",
            limit=2000,
            scroll_filter=QFilter(
                must=[FieldCondition(key="workspace_id", match=MatchValue(value=workspace_id))]
            )
        )
        sources = set()
        for p in points:
            source_name = p.payload.get("source_name")
            if source_name:
                sources.add(source_name)
        
        return sorted(list(sources))
    except Exception as e:
        print(f"Error getting references: {e}")
        return []

@app.get("/pdf")
def get_pdf(workspace_id: str, pdf: str):
    """Serve PDF file to client viewer - workspace-specific"""
    workspace_id = str(workspace_id).strip().lower()
    try:
        # Filter by both workspace_id AND source_name to get the correct file
        points, _ = qdrant.scroll(
            collection_name="knowledge_docs",
            limit=1,
            scroll_filter=QFilter(
                must=[
                    FieldCondition(key="workspace_id", match=MatchValue(value=workspace_id)),
                    FieldCondition(key="source_name", match=MatchValue(value=pdf)),
                    FieldCondition(key="source_type", match=MatchValue(value="pdf"))
                ]
            )
        )
        if not points:
            return JSONResponse({"error": "PDF not found"}, status_code=404)
        
        # Get the workspace-specific file path
        file_path = points[0].payload.get("source_url")
        if not file_path or not os.path.exists(file_path):
            return JSONResponse({"error": "File missing on server"}, status_code=404)
        
        return FileResponse(file_path, media_type="application/pdf", filename=pdf)
    except Exception as e:
        return JSONResponse({"error": str(e)}, status_code=400)

@app.post("/query")
async def query(question: str = Form(...), workspace_id: str = Form(...), session_id: str = Form(None)):
    workspace_id = str(workspace_id).strip().lower()
    session_id = str(session_id).strip() if session_id else None
    return query_rag(question, workspace_id, session_id)

@app.delete("/workspaces/{workspace_id}/references/{ref_name:path}")
async def delete_reference(
    workspace_id: str, 
    ref_name: str, 
    session_id: str = Query(None)
):
    """Delete a specific reference from workspace - only deletes from THIS workspace"""
    workspace_id = str(workspace_id).strip().lower()  
    ref_name = unquote(str(ref_name).strip())
    session_id = str(session_id).strip() if session_id else None
    
    print(f"Deleting reference: {ref_name} from workspace: {workspace_id}")
    
    try:
        # CRITICAL: Filter by BOTH workspace_id AND source_name
        # This ensures we only delete from the specific workspace
        filters = [
            FieldCondition(key="workspace_id", match=MatchValue(value=workspace_id)),
            FieldCondition(key="source_name", match=MatchValue(value=ref_name))
        ]
        
        points, _ = qdrant.scroll(
            collection_name="knowledge_docs",
            limit=10000,
            scroll_filter=QFilter(must=filters)
        )
        
        if not points:
            return JSONResponse(
                {"status": "not_found", "reference": ref_name},
                status_code=404
            )
        
        # Collect file paths for PDFs that need to be deleted
        # ONLY for this workspace
        file_paths_to_delete = set()
        for p in points:
            source_type = p.payload.get("source_type")
            source_url = p.payload.get("source_url")
            if source_type == "pdf" and source_url:
                file_paths_to_delete.add(source_url)
        
        # Delete from Qdrant
        point_ids = [p.id for p in points]
        qdrant.delete(
            collection_name="knowledge_docs",
            points_selector=PointIdsList(points=point_ids)
        )
        deleted_count = len(point_ids)
        print(f"✅ Deleted {deleted_count} points from Qdrant for workspace: {workspace_id}")
        
        # Delete physical PDF files
        # These are workspace-specific (filename format: workspace__filename.pdf)
        for file_path in file_paths_to_delete:
            try:
                if os.path.exists(file_path):
                    os.remove(file_path)
                    print(f"✅ Deleted file: {file_path}")
            except Exception as e:
                print(f"⚠️ Could not delete file {file_path}: {e}")
        
        return {"status": "deleted", "reference": ref_name, "count": deleted_count}
    except Exception as e:
        print(f"❌ Error deleting reference: {e}")
        import traceback
        traceback.print_exc()
        return JSONResponse({"error": str(e)}, status_code=400)

@app.post("/cleanup")
async def cleanup(data: dict):
    """Cleanup workspace data when tab closes - workspace-specific"""
    workspace_id = str(data.get("workspace_id", "")).strip().lower()
    session_id = data.get("session_id", "")
    
    if not workspace_id or not session_id:
        return JSONResponse({"error": "Invalid request"}, status_code=400)
    
    try:
        # Filter by BOTH workspace_id AND session_id
        # This ensures cleanup only affects this specific workspace session
        filters = [
            FieldCondition(key="workspace_id", match=MatchValue(value=workspace_id)),
            FieldCondition(key="session_id", match=MatchValue(value=session_id))
        ]
        
        points, _ = qdrant.scroll(
            collection_name="knowledge_docs",
            limit=10000,
            scroll_filter=QFilter(must=filters)
        )
        
        cleaned_count = 0
        if points:
            file_paths_to_delete = set()
            for p in points:
                source_type = p.payload.get("source_type")
                if source_type == "pdf":
                    source_url = p.payload.get("source_url")
                    if source_url:
                        file_paths_to_delete.add(source_url)
            
            point_ids = [p.id for p in points]
            qdrant.delete(
                collection_name="knowledge_docs",
                points_selector=PointIdsList(points=point_ids)
            )
            cleaned_count = len(point_ids)
            
            # Delete workspace-specific PDF files
            for file_path in file_paths_to_delete:
                try:
                    if os.path.exists(file_path):
                        os.remove(file_path)
                        print(f"✅ Deleted file: {file_path}")
                except Exception as e:
                    print(f"⚠️ Could not delete file {file_path}: {e}")
        
        print(f"✅ Cleaned up {cleaned_count} points for workspace: {workspace_id}, session: {session_id}")
        return {"status": "cleaned", "workspace": workspace_id, "count": cleaned_count}
    except Exception as e:
        print(f"❌ Error cleaning up: {e}")
        import traceback
        traceback.print_exc()
        return JSONResponse({"error": str(e)}, status_code=400)