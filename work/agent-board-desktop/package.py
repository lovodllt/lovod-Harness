"""Prepare the desktop app, then package x64 builds for Windows and Debian/Ubuntu."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import shutil
import struct
import subprocess

DESKTOP = Path(__file__).resolve().parent
ROOT = DESKTOP.parents[1]
WORK = ROOT / "work/desktop-build"
NAME = "lovod-lookout"
VERSION = json.loads((DESKTOP / "package.json").read_text())["version"]
ELECTRON = "45.5.0"
RELEASE = f"https://github.com/electron/electron/releases/download/v{ELECTRON}"


def command(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def runtime_archive(platform: str) -> Path:
    downloads = WORK / "downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    sums = downloads / "SHASUMS256.txt"
    if not sums.is_file():
        command("curl", "-fLsS", "--retry", "2", f"{RELEASE}/SHASUMS256.txt", "-o", str(sums))
    filename = f"electron-v{ELECTRON}-{platform}-x64.zip"
    expected = next(digest for digest, name in map(str.split, sums.read_text().splitlines()) if name.lstrip("*") == filename)
    for archive in (downloads / f"mirror-{filename}", downloads / filename):
        if archive.is_file():
            with archive.open("rb") as contents:
                if hashlib.file_digest(contents, "sha256").hexdigest() == expected:
                    return archive
    archive = downloads / filename
    command("curl", "-fLsS", "--retry", "2", f"{RELEASE}/{filename}", "-o", str(archive))
    with archive.open("rb") as contents:
        if hashlib.file_digest(contents, "sha256").hexdigest() != expected:
            raise SystemExit(f"Electron 校验失败: {filename}")
    return archive


def prepare() -> None:
    payload = WORK / "app"
    if payload.exists():
        shutil.rmtree(payload)
    command("npm", "--prefix", str(ROOT / "work/agent-board-web"), "run", "build")
    command("node", str(DESKTOP / "prepare.mjs"), str(payload))


def platform_payload(platform: str) -> Path:
    folder = WORK / platform
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir()
    command("unzip", "-q", str(runtime_archive(platform)), "-d", str(folder))
    shutil.copytree(WORK / "app", folder / "resources/app")
    (folder / "resources/default_app.asar").unlink(missing_ok=True)
    extension = ".exe" if platform == "win32" else ""
    (folder / f"electron{extension}").rename(folder / f"{NAME}{extension}")
    return folder


def windows() -> Path:
    payload = platform_payload("win32")
    png = (WORK / "app/board-192.png").read_bytes()
    (payload / "lookout.ico").write_bytes(
        struct.pack("<HHHBBBBHHII", 0, 1, 1, 192, 192, 0, 0, 1, 32, len(png), 22) + png
    )
    removed = WORK / "remove-files.nsh"
    files = [path for path in payload.rglob("*") if path.is_file()]
    folders = sorted((p for p in payload.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True)
    lines = [f'Delete "$INSTDIR\\{PureWindowsPath(path.relative_to(payload))}"' for path in files]
    lines.extend(f'RMDir "$INSTDIR\\{PureWindowsPath(path.relative_to(payload))}"' for path in folders)
    removed.write_text("\n".join(lines) + "\n")
    installer = WORK / f"{NAME}-{VERSION}-windows-x64-setup.exe"
    command(os.getenv("MAKENSIS", "makensis"), "-V2", f"-DPACKAGE_DIR={payload}",
            f"-DOUTPUT_FILE={installer}", f"-DREMOVE_FILES={removed}", f"-DVERSION={VERSION}",
            str(DESKTOP / "windows.nsi"))
    return installer


def linux() -> Path:
    payload = platform_payload("linux")
    package = WORK / "deb"
    if package.exists():
        shutil.rmtree(package)
    opt = package / f"opt/{NAME}"
    opt.parent.mkdir(parents=True)
    payload.rename(opt)
    (opt / "chrome-sandbox").chmod(0o4755)
    applications = package / "usr/share/applications"
    applications.mkdir(parents=True)
    (applications / f"{NAME}.desktop").write_text(
        f"[Desktop Entry]\nType=Application\nName={NAME}\nExec=/opt/{NAME}/{NAME}\n"
        f"Icon=/opt/{NAME}/resources/app/board-192.png\nTerminal=false\nCategories=Utility;\n"
    )
    control = package / "DEBIAN"
    control.mkdir()
    (control / "control").write_text(
        f"Package: {NAME}\nVersion: {VERSION}\nArchitecture: amd64\nMaintainer: {NAME} contributors\n"
        "Depends: libc6 (>= 2.31), libgtk-3-0t64 | libgtk-3-0, libnss3, libnspr4, libx11-6, "
        "libx11-xcb1, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, "
        "libxrandr2, libgbm1, libdrm2, libasound2t64 | libasound2, libatk1.0-0t64 | libatk1.0-0, "
        "libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, "
        "libcups2t64 | libcups2, libdbus-1-3, libglib2.0-0t64 | libglib2.0-0, libexpat1, libpango-1.0-0, libcairo2\n"
        "Description: Local AI session dashboard and Tailscale sync client\n"
    )
    artifact = WORK / f"{NAME}_{VERSION}_amd64.deb"
    command("desktop-file-validate", str(applications / f"{NAME}.desktop"))
    command("dpkg-deb", "--root-owner-group", "-Zxz", "-z3", "--threads-max=3", "--build", str(package), str(artifact))
    return artifact


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "windows", "linux", "all"])
    args = parser.parse_args()
    WORK.mkdir(parents=True, exist_ok=True)
    if args.action in ("prepare", "all"):
        prepare()
    if args.action in ("linux", "all"):
        print(linux())
    if args.action in ("windows", "all"):
        print(windows())
