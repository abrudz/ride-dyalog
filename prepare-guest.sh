#!/usr/bin/env bash
# Builds local/dyalog.ext4, the read-only disk holding the Dyalog interpreter, and fetches the
# Debian root image it runs on. Needs curl, dpkg-deb, mke2fs and debugfs; no root or loop device.
set -euo pipefail

cd -- "$(dirname -- "$0")"
mkdir -p local
assets=$PWD/local
unkernel=0.3.0-261130-3ef745b
dyalog=21.0.55109
debian_hash=3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450
dyalog_hash=7ac252a4e7e72d48bfc286d585393429a3110f4dd4896a4654cccbe55a8a7513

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

# The interpreter, Conga (the RIDE server needs it), the session start-up code, SALT and user
# commands, the libraries (HttpCommand among them), the standard workspaces, and mapl, the
# launcher that sets up SALT's folders and the user configuration. GUI, .NET, the bundled RIDE
# app, help and samples have no use in the guest and stay out.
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
        "$package_dir/dyalog.ver.dcfg.template" "$package_dir/languagebar.json"
cp -a -- "$work/pkg/$package_dir/." "$work/root/"
cp -- "$work/pkg/$package_dir/LICENSE" "$assets/dyalog-LICENSE"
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
