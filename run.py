"""
Server launcher for Slate.
Runs FastAPI on http://localhost:8000 using Uvicorn.
"""
import uvicorn
import database

if __name__ == "__main__":
    print("==================================================")
    print("                      SLATE                       ")
    print("==================================================")
    print("Verifying Neon PostgreSQL schema...")
    database.init_db()
    print("Launching Slate server on http://localhost:8000 ...")
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=False)
