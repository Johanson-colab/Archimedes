import importlib.util
import json
import sys
print(json.dumps({"version": list(sys.version_info[:3]), "packages": {name: importlib.util.find_spec(name) is not None for name in ["requests", "dotenv", "PIL", "markitdown", "pypdfium2"]}}))
