"""Consistent backup with SQLite backup API; immutable content hashes; no overwrite restore."""
import argparse,hashlib,pathlib,sqlite3,shutil,json,os,tempfile
def sha(path):
 h=hashlib.sha256()
 with path.open("rb") as f:
  for chunk in iter(lambda:f.read(1024*1024),b""):h.update(chunk)
 return h.hexdigest()
def verify(directory):
 directory=pathlib.Path(directory)
 manifest=json.loads((directory/"backup-manifest.json").read_text())
 for name,digest in manifest.items():
  p=pathlib.PurePosixPath(name)
  if p.is_absolute() or ".." in p.parts:raise ValueError("Invalid manifest path")
  f=directory.joinpath(*p.parts)
  if not f.is_file() or sha(f)!=digest:raise ValueError("Hash mismatch: "+name)
 with sqlite3.connect(directory/"controller.sqlite3") as db:
  if db.execute("PRAGMA integrity_check").fetchone()[0]!="ok":raise ValueError("Database corrupt")
  for (h,) in db.execute("SELECT DISTINCT sha FROM assets"):
   if manifest.get("objects/"+h)!=h:raise ValueError("Asset missing: "+h)
 return manifest
def backup(source,dest):
 source=pathlib.Path(source).resolve();dest=pathlib.Path(dest).resolve()
 if dest.exists():raise FileExistsError(dest)
 dest.parent.mkdir(parents=True,exist_ok=True)
 with tempfile.TemporaryDirectory(dir=dest.parent) as work:
  root=pathlib.Path(work)/"snapshot";root.mkdir();(root/"objects").mkdir()
  with sqlite3.connect(source/"controller.sqlite3") as db,sqlite3.connect(root/"controller.sqlite3") as out:db.backup(out)
  with sqlite3.connect(root/"controller.sqlite3") as db: hashes=[x[0] for x in db.execute("SELECT DISTINCT sha FROM assets")]
  for h in hashes:
   if len(h)!=64 or any(c not in "0123456789abcdef" for c in h):raise ValueError("Invalid asset digest")
   shutil.copyfile(source/"objects"/h,root/"objects"/h)
  manifest={p.relative_to(root).as_posix():sha(p) for p in root.rglob("*") if p.is_file()};(root/"backup-manifest.json").write_text(json.dumps(manifest,indent=2))
  verify(root);os.replace(root,dest)
def restore(source,dest):
 source=pathlib.Path(source).resolve();dest=pathlib.Path(dest).resolve()
 if dest.exists():raise FileExistsError(dest)
 manifest=verify(source);dest.parent.mkdir(parents=True,exist_ok=True)
 with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
  root=pathlib.Path(tmp)/"restore";root.mkdir()
  for n in manifest:
   f=root/n;f.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source/n,f)
  shutil.copyfile(source/"backup-manifest.json",root/"backup-manifest.json");verify(root);os.replace(root,dest)
if __name__=="__main__":
 p=argparse.ArgumentParser();p.add_argument("operation",choices=["backup","restore","verify"]);p.add_argument("source");p.add_argument("destination",nargs="?");a=p.parse_args()
 if a.operation=="verify":verify(a.source)
 elif a.operation=="backup":backup(a.source,a.destination)
 else:restore(a.source,a.destination)
 print("Verified",a.operation)
