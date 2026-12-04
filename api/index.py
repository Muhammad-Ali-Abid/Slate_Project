import os
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import database
from app import app

# Ensure database is initialized on serverless cold start
if not os.path.exists(database.DB_FILE):
    database.init_db()
