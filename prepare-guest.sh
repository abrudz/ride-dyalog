#!/usr/bin/env bash
# Builds local/dyalog.ext4, the read-only disk holding the Dyalog interpreter, and
# local/dotnet.erofs, the read-only disk holding the .NET runtime, and fetches the Debian root
# image they run on. Needs curl, dpkg-deb, tar, mke2fs, debugfs and mkfs.erofs (erofs-utils); no
# root or loop device.
set -euo pipefail

cd -- "$(dirname -- "$0")"
mkdir -p local
assets=$PWD/local
unkernel=0.3.0-261130-3ef745b
dyalog=21.0.55109
debian_hash=3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450
dyalog_hash=7ac252a4e7e72d48bfc286d585393429a3110f4dd4896a4654cccbe55a8a7513
dotnet=10.0.15
dotnet_hash=1e963b7c51de5fd51fbd8b7059a8e5b7c19351f46fc5cea8723adf2e458cf4b1

work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT

download() {
    local name=$1 hash=$2 url=$3
    if [[ ! -f $assets/$name ]]; then
        curl --fail --location --silent --show-error --retry 2 -o "$work/$name" "$url"
        echo "$hash  $work/$name" | sha256sum --check --quiet
        mv -- "$work/$name" "$assets/$name"
    else
        echo "$hash  $assets/$name" | sha256sum --check --quiet
    fi
}

download debian.erofs "$debian_hash" \
    "https://github.com/pithings/unkernel/releases/download/v$unkernel/debian.erofs"
download dyalog.deb "$dyalog_hash" \
    "https://dyalog.com/uploads/php/download.dyalog.com/download.php?file=21.0/linux_64_${dyalog}_unicode.aarch64.deb"
[[ $(dpkg-deb -f "$assets/dyalog.deb" Architecture) == arm64 ]]
[[ $(dpkg-deb -f "$assets/dyalog.deb" Version) == "$dyalog" ]]
download dotnet-runtime.tar.gz "$dotnet_hash" \
    "https://builds.dotnet.microsoft.com/dotnet/Runtime/$dotnet/dotnet-runtime-$dotnet-linux-arm64.tar.gz"

# The interpreter, Conga (the RIDE server needs it), the session start-up code, SALT and user
# commands, the libraries (HttpCommand among them), the standard workspaces, mapl, the launcher
# that sets up SALT's folders and the user configuration, and the .NET bridge (for .NET 10).
# GUI, the bundled RIDE app, help and samples have no use in the guest and stay out.
package_dir=./opt/mdyalog/21.0/64/unicode
mkdir -p "$work/pkg" "$work/root"
dpkg-deb --fsys-tarfile "$assets/dyalog.deb" |
    tar -xf - -C "$work/pkg" "$package_dir/dyalog" "$package_dir/LICENSE" \
        "$package_dir/aplkeys" "$package_dir/apltrans" "$package_dir/default.dse" \
        "$package_dir/lib/conga37_64.so" "$package_dir/lib/libconga37ssl64.so" \
        "$package_dir/lib/dyalog64.so" \
        "$package_dir/StartupSession.aplf" "$package_dir/StartupSession" \
        "$package_dir/SALT" "$package_dir/Library" "$package_dir/aplunicd.ini" \
        "$package_dir/ws" "$package_dir/mapl" "$package_dir/dyalog.dcfg.template" \
        "$package_dir/dyalog.ver.dcfg.template" "$package_dir/languagebar.json" \
        "$package_dir/libnethost.so" "$package_dir/Dyalog.Net.Bridge.dll" \
        "$package_dir/Dyalog.Net.Bridge.Host.Linux.dll" "$package_dir/Dyalog.Net.Bridge.deps.json" \
        "$package_dir/Dyalog.Net.Bridge.runtimeconfig.json" "$package_dir/Lokad.ILPack.dll"
cp -a -- "$work/pkg/$package_dir/." "$work/root/"
cp -- "$work/pkg/$package_dir/LICENSE" "$assets/dyalog-LICENSE"

# Replaces the one line of file $1 that is $2 with $3.
replace_line() {
    local file=$1 old=$2 new=$3
    if [[ $(grep -cxF -- "$old" "$file") != 1 ]]; then
        echo "prepare-guest: $file has no single line '$old'" >&2
        exit 1
    fi
    OLD=$old NEW=$new awk '$0 == ENVIRON["OLD"] { $0 = ENVIRON["NEW"] } { print }' "$file" > "$file.new"
    mv -- "$file.new" "$file"
}

# The .NET runtime starts at the first use of .NET in a session: its start takes seconds, and its
# memory would be in the warm-start snapshot. Two parts of Dyalog's start would start it. Dyalog
# keeps the outcome of a session's first attempt to load .NET, so the runtime cannot be held back
# until the start is over; the disk carries both parts changed:
# - Link's file watcher loads .NET when Link is loaded, to watch linked directories with
#   FileSystemWatcher. The watcher is told there is no .NET: Link does not watch linked
#   directories, as on a system without .NET.
# - Building the user command cache, which a first start does, runs DyalogBuild's List, which runs
#   the command's set-up at level 1, where it asks .NET for its version. List needs only
#   DyaVersion, which level 0 sets; ]DBuild and ]DTest still run level 1 themselves.
replace_line "$work/root/StartupSession/Link/Watcher.apln" \
    '    (DOTNET DOTNETCORE)←HasDotNet ⍝ cache result' \
    '    (DOTNET DOTNETCORE)←0 0'
replace_line "$work/root/SALT/spice/DyalogBuild.dyalog" \
    '      Init 1   ⍝ make sure _Version is available...' \
    '      Init 0   ⍝ make sure _Version is available...'
# Where the guest mounts the .NET disk (src/guest.mjs).
mkdir -- "$work/root/dotnet"
chmod -R u=rwX,go=rX "$work/root"
chmod 755 "$work/root/dyalog" "$work/root/mapl"

# Digest of files Dyalog does not read while starting, so the warm-start snapshot does not cache
# them. The browser check has the guest compute the same digest, which proves the page reads the
# disk image correctly from its host.
(cd "$work/root" && export LC_ALL=C && cat ws/*.dws SALT/spice/*.dyalog | sha256sum | cut -d' ' -f1) > "$assets/dyalog-check.sha256"

# Fixed timestamps, UUID, hash seed and ownership make the image byte-reproducible for a given
# e2fsprogs version, so a VM snapshot taken in CI matches the disk the page serves.
size_mib=$(( $(du -sm "$work/root" | cut -f1) * 5 / 4 + 8 ))
find "$work/root" -exec touch -d @1700000000 {} +
export E2FSPROGS_FAKE_TIME=1700000000
uuid=5d0b3c1e-8f7a-4e2b-9c61-2a4f8e9d7b13
mke2fs -q -t ext4 -m 0 -b 4096 -L dyalog -U "$uuid" \
    -E root_owner=0:0,hash_seed=$uuid,lazy_itable_init=0,lazy_journal_init=0 \
    -d "$work/root" "$work/dyalog.ext4" "${size_mib}M"
while IFS= read -r path; do
    for field in uid gid; do printf 'set_inode_field "%s" %s 0\n' "$path" "$field"; done
    printf 'set_inode_field "%s" ctime @1700000000\n' "$path"
done < <(cd "$work/root"; find . -mindepth 1 -printf '/%P\n' | LC_ALL=C sort) > "$work/normalise"
if ! debugfs -w -f "$work/normalise" "$work/dyalog.ext4" > "$work/debugfs.log" 2>&1 ||
    grep -v -E '^(debugfs |debugfs: |$)' "$work/debugfs.log"; then
    cat "$work/debugfs.log" >&2
    exit 1
fi
mv -- "$work/dyalog.ext4" "$assets/dyalog.ext4"
sha256sum "$assets/dyalog.ext4"

# The .NET runtime (Microsoft.NETCore.App for linux-arm64), which the bridge starts at the first
# use of .NET; Dyalog finds it through DOTNET_ROOT (src/guest.mjs). It is a disk of its own, so the
# interpreter disk keeps its format and the page fetches the runtime only when .NET is used.
mkdir -p "$work/dotnet"
tar -xzf "$assets/dotnet-runtime.tar.gz" -C "$work/dotnet"
cp -- "$work/dotnet/LICENSE.txt" "$assets/dotnet-LICENSE.txt"
cp -- "$work/dotnet/ThirdPartyNotices.txt" "$assets/dotnet-THIRD-PARTY-NOTICES.txt"
chmod -R u=rwX,go=rX "$work/dotnet"

# Compressed: the runtime takes 86 MiB, close to GitHub's 100 MB file limit as ext4. The guest
# kernel reads LZMA with a small dictionary: level 0 has 256 KiB, while the default level's 8 MiB
# cannot be allocated, and its LZ4 decompression fails. 64 KiB clusters bring the image to about
# 28 MB. Fixed timestamps, UUID and ownership and no extended attributes make the image
# byte-reproducible for a given erofs-utils version, as the interpreter disk is.
find "$work/dotnet" -exec touch -d @1700000000 {} +
if ! mkfs.erofs -zlzma,0 -C65536 -Eztailpacking,fragments -T1700000000 --all-root -x-1 \
    -U 7c1e5b2a-3d4f-4e6a-8b9c-0d1e2f3a4b5c -L dotnet "$work/dotnet.erofs" "$work/dotnet" > "$work/mkfs.log" 2>&1; then
    cat "$work/mkfs.log" >&2
    exit 1
fi
mv -- "$work/dotnet.erofs" "$assets/dotnet.erofs"
sha256sum "$assets/dotnet.erofs"
