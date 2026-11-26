"""
Server launcher for Slate.
Runs FastAPI on http://localhost:8000 using Uvicorn.
"""
import uvicorn
import database
import subprocess

def free_port(port: int):
    """Kill any process currently occupying the given port (Windows)."""
    try:
        result = subprocess.run(
            [
                "powershell", "-NoProfile", "-Command",
                f"Get-NetTCPConnection -LocalPort {port} -ErrorAction SilentlyContinue "
                f"| ForEach-Object {{ Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }}"
            ],
            capture_output=True, text=True, timeout=10
        )
        if result.returncode == 0:
            print(f"Port {port} is clear.")
    except Exception:
        pass  # Non-critical; Uvicorn will surface any real conflict

if __name__ == "__main__":
    print("==================================================")
    print("                      SLATE                       ")
    print("==================================================")
    print("Verifying database...")
    database.init_db()
    print("Freeing port 8000 if occupied...")
    free_port(8000)
    print("Launching Slate server on http://localhost:8000 ...")
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=False)
