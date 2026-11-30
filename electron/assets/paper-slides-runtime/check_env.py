"""Inspect the task's selected runtime without exposing credentials."""
import importlib.util
import json
import os
import shutil
import subprocess
import sys

commands = {name: os.environ.get(variable) or shutil.which(name) for name, variable in [('node', 'ARCHIMEDES_SLIDES_NODE'), ('soffice', 'ARCHIMEDES_SLIDES_SOFFICE')]}
packages = {name: importlib.util.find_spec(name) is not None for name in ['requests', 'dotenv', 'PIL', 'markitdown', 'pypdfium2']}
modules = {}
if commands['node']:
    code = 'const r={};for(const n of ["pptxgenjs","react","react-dom/server","react-icons/fa","sharp"]){try{require(n);r[n]=true}catch{r[n]=false}}console.log(JSON.stringify(r))'
    checked = subprocess.run([commands['node'], '-e', code], capture_output=True, text=True, timeout=30)
    if checked.returncode == 0:
        modules = json.loads(checked.stdout)
print(json.dumps({'python': sys.executable, 'commands': commands, 'python_packages': packages, 'node_modules': modules,
                  'mineru_token_configured': bool(os.environ.get('MINERU_API_TOKEN', '').strip()),
                  'managed': bool(os.environ.get('ARCHIMEDES_SLIDES_PYTHON')),
                  'note': 'PDFium renders PDF pages; Poppler and global Conda/npm packages are not required in Archimedes. Presence checks do not establish authentication or visual quality.'}, indent=2))
