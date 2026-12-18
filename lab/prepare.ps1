# Execute from the repository root. Does not read game ROMs or saves.
$ErrorActionPreference = 'Stop'
$assets = Join-Path (Get-Location) 'link-spike-assets'
New-Item -ItemType Directory -Path $assets -Force | Out-Null
$base = 'https://raw.githubusercontent.com/Spuds0588/mgba-splitscreen/a8cb708e04be7d0ba8eabfd6b44349a43bc59607/mgba-splitscreen/'
$files = @('linktest/main.c', 'linktest/crt0.s', 'linktest/link.ld', 'linktest/fix_header.py', 'web/mgba-splitscreen-web.js', 'web/mgba-splitscreen-web.wasm')
foreach ($file in $files) {
    Invoke-WebRequest -UseBasicParsing -Uri ($base + $file) -OutFile (Join-Path $assets (Split-Path $file -Leaf))
}
$checksums = @{
    'mgba-splitscreen-web.js' = 'A1876C78A8E01B3F443682C5F26B3CEE0D786B07A590CBA0905F91CD08052E59'
    'mgba-splitscreen-web.wasm' = 'FABE384A48841445CE821AB079E7A22F2752F791CA2CEC8017C6DF01D2BBF94B'
}
foreach ($file in $checksums.Keys) {
    $hash = (Get-FileHash -LiteralPath (Join-Path $assets $file) -Algorithm SHA256).Hash
    if ($hash -ne $checksums[$file]) { throw "Hash divergente: $file" }
}
$utf8 = [Text.UTF8Encoding]::new($false)
$boot = Join-Path $assets 'crt0.s'
[IO.File]::WriteAllText($boot, [IO.File]::ReadAllText($boot).Replace('MGBA_SPLITSCREEN LINK', 'MGBA SPLIT  '), $utf8)
$fix = Join-Path $assets 'fix_header.py'
[IO.File]::WriteAllText($fix, [IO.File]::ReadAllText($fix).Replace('(0x100 - s) & 0xFF', '(-s - 0x19) & 0xFF'), $utf8)
docker run --rm --network none --mount "type=bind,source=$assets,target=/work" -w /work --entrypoint bash devkitpro/devkitarm -lc 'set -e; b=/opt/devkitpro/devkitARM/bin/arm-none-eabi; "$b-gcc" -mcpu=arm7tdmi -marm -O2 -ffreestanding -fno-builtin -c crt0.s -o crt0.o; "$b-gcc" -mcpu=arm7tdmi -marm -O2 -ffreestanding -fno-builtin -c main.c -o main.o; "$b-ld" -T link.ld -o linktest.elf crt0.o main.o; "$b-objcopy" -O binary linktest.elf linktest.gba; python3 fix_header.py linktest.gba'
if ($LASTEXITCODE -ne 0) { throw 'Falha ao compilar a ROM diagnostica' }
Write-Output 'Artefatos preparados em link-spike-assets/'
