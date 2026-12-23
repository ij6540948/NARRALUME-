import tempfile,pathlib,os
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);os.environ["FILMFORGE_DATA"]=str(root/"source")
 from services.controller import ROOT
 from services.backup import backup,verify,restore
 backup(ROOT,root/"bak");verify(root/"bak");restore(root/"bak",root/"restored");verify(root/"restored")
 try:restore(root/"bak",root/"restored");raise AssertionError("overwritten")
 except FileExistsError:pass
 f=next((root/"bak"/"objects").iterdir());f.write_bytes(b"corrupt")
 try:verify(root/"bak");raise AssertionError("corruption accepted")
 except ValueError:pass
 print("PASS consistent SQLite/object backup, restore, corruption rejection and no overwrite")
