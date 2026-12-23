Add-Type -AssemblyName System.Drawing

$srcDir = 'C:\Users\IZI\play-os\catalogos_brutos'
$pubDir = 'C:\Users\IZI\play-os\public\catalogo'
$prodDir = Join-Path $pubDir 'prod'
$fontDir = Join-Path $pubDir 'fontes'
$cartDir = Join-Path $pubDir 'cartelas'
New-Item -ItemType Directory -Force $prodDir, $fontDir, $cartDir | Out-Null

$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]82)

function Save-Jpg($bmp, $path) {
  $bmp.Save($path, $enc, $ep)
}

function Load-Oriented($path, $orientacao) {
  $img = [System.Drawing.Image]::FromFile($path)
  try {
    $ori = $img.GetPropertyItem(274).Value[0]
    if ($ori -eq 6) { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone) }
    elseif ($ori -eq 3) { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }
    elseif ($ori -eq 8) { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone) }
  } catch {}
  if ($orientacao -eq 'girado_90_horario') {
    # Na foto IMG_7355 o topo do catálogo está à direita -> girar 270 graus (90 anti-horário) deixa em pé
    $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone)
  } elseif ($orientacao -eq 'girado_90_antihorario') {
    $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone)
  } elseif ($orientacao -eq 'girado_180') {
    $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone)
  }
  return $img
}

function Find-WhiteBox($bmp) {
  # Reduz para 320px p/ achar o retângulo branco interno do catálogo instantaneamente
  $scale = 320.0 / [Math]::Max($bmp.Width, $bmp.Height)
  $sw = [Math]::Max(1, [int]($bmp.Width * $scale))
  $sh = [Math]::Max(1, [int]($bmp.Height * $scale))
  $small = New-Object System.Drawing.Bitmap($sw, $sh)
  $g = [System.Drawing.Graphics]::FromImage($small)
  $g.DrawImage($bmp, 0, 0, $sw, $sh)
  $g.Dispose()

  $rowWhite = New-Object int[] $sh
  $colWhite = New-Object int[] $sw
  for ($y = 0; $y -lt $sh; $y++) {
    for ($x = 0; $x -lt $sw; $x++) {
      $c = $small.GetPixel($x, $y)
      $maxC = [Math]::Max($c.R, [Math]::Max($c.G, $c.B))
      $minC = [Math]::Min($c.R, [Math]::Min($c.G, $c.B))
      if ($minC -gt 205 -and ($maxC - $minC) -lt 28) {
        $rowWhite[$y]++
        $colWhite[$x]++
      }
    }
  }
  $small.Dispose()

  $minX = 0; $maxX = $sw - 1; $minY = 0; $maxY = $sh - 1
  for ($x = 0; $x -lt $sw; $x++) { if ($colWhite[$x] -gt ($sh * 0.40)) { $minX = $x; break } }
  for ($x = $sw - 1; $x -ge 0; $x--) { if ($colWhite[$x] -gt ($sh * 0.40)) { $maxX = $x; break } }
  for ($y = 0; $y -lt $sh; $y++) { if ($rowWhite[$y] -gt ($sw * 0.40)) { $minY = $y; break } }
  for ($y = $sh - 1; $y -ge 0; $y--) { if ($rowWhite[$y] -gt ($sw * 0.40)) { $maxY = $y; break } }

  if (($maxX - $minX) -lt ($sw * 0.4) -or ($maxY - $minY) -lt ($sh * 0.4)) {
    return @{ x = [int]($bmp.Width * 0.06); y = [int]($bmp.Height * 0.10); w = [int]($bmp.Width * 0.88); h = [int]($bmp.Height * 0.78) }
  }
  $rx = [int]($minX / $scale); $ry = [int]($minY / $scale)
  $rw = [int](($maxX - $minX + 1) / $scale); $rh = [int](($maxY - $minY + 1) / $scale)
  $padX = [int]($rw * 0.015); $padY = [int]($rh * 0.01)
  return @{ x = $rx + $padX; y = $ry + $padY; w = [Math]::Max(10, $rw - 2 * $padX); h = [Math]::Max(10, $rh - 2 * $padY) }
}

function Crop-Square($srcImg, $x, $y, $w, $h, $outPath) {
  $cx = [Math]::Max(0, [Math]::Min($srcImg.Width - 2, [int]$x))
  $cy = [Math]::Max(0, [Math]::Min($srcImg.Height - 2, [int]$y))
  $cw = [Math]::Max(2, [Math]::Min($srcImg.Width - $cx, [int]$w))
  $ch = [Math]::Max(2, [Math]::Min($srcImg.Height - $cy, [int]$h))
  $size = 300
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::White)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $scale = [Math]::Min(($size - 16) / [double]$cw, ($size - 16) / [double]$ch)
  $dw = [int]($cw * $scale); $dh = [int]($ch * $scale)
  $dx = [int](($size - $dw) / 2); $dy = [int](($size - $dh) / 2)
  $g.DrawImage($srcImg, (New-Object System.Drawing.Rectangle($dx, $dy, $dw, $dh)), (New-Object System.Drawing.Rectangle($cx, $cy, $cw, $ch)), [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  Save-Jpg $bmp $outPath
  $bmp.Dispose()
}

function Draw-LatexBalloon($hexColor, $linha, $outPath) {
  $size = 300
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::White)
  $baseCol = [System.Drawing.ColorTranslator]::FromHtml($hexColor)
  $isMetal = $linha -match 'Chrome|Glossy|Reflex|Met[aá]lic|Perolado|Satin'
  $isCristal = $linha -match 'Cristal|Transparente'

  # Sombra suave
  $shBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(24, 15, 23, 42))
  $g.FillEllipse($shBrush, 95, 258, 110, 18)
  $shBrush.Dispose()

  # Nó do balão
  $knotPts = @(
    (New-Object System.Drawing.Point(140, 236)),
    (New-Object System.Drawing.Point(160, 236)),
    (New-Object System.Drawing.Point(150, 224))
  )
  $kBrush = New-Object System.Drawing.SolidBrush($baseCol)
  $g.FillPolygon($kBrush, $knotPts)
  $kBrush.Dispose()

  # Corpo oval do balão com gradiente realista 3D
  $rect = New-Object System.Drawing.Rectangle(62, 26, 176, 204)
  $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $gp.AddEllipse($rect)
  $pgb = New-Object System.Drawing.Drawing2D.PathGradientBrush($gp)
  $pgb.CenterPoint = New-Object System.Drawing.PointF(122, 84)
  $rHi = [Math]::Min(255, $baseCol.R + $(if ($isMetal) { 115 } else { 65 }))
  $gHi = [Math]::Min(255, $baseCol.G + $(if ($isMetal) { 115 } else { 65 }))
  $bHi = [Math]::Min(255, $baseCol.B + $(if ($isMetal) { 115 } else { 65 }))
  $alpha = $(if ($isCristal) { 145 } else { 255 })
  $pgb.CenterColor = [System.Drawing.Color]::FromArgb($alpha, $rHi, $gHi, $bHi)
  $rLo = [Math]::Max(0, $baseCol.R - 38)
  $gLo = [Math]::Max(0, $baseCol.G - 38)
  $bLo = [Math]::Max(0, $baseCol.B - 38)
  $pgb.SurroundColors = @([System.Drawing.Color]::FromArgb($alpha, $rLo, $gLo, $bLo))
  $g.FillPath($pgb, $gp)
  $pgb.Dispose()

  # Contorno sutil (ajuda balões brancos/transparentes)
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(55, 100, 116, 139), 2)
  $g.DrawPath($pen, $gp)
  $pen.Dispose()
  $gp.Dispose()

  # Brilho especular
  $specA = $(if ($isMetal) { 180 } else { 110 })
  $spec = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($specA, 255, 255, 255))
  $g.FillEllipse($spec, 94, 52, 34, 56)
  $spec.Dispose()

  $g.Dispose()
  Save-Jpg $bmp $outPath
  $bmp.Dispose()
}

function Color-Hex($cor, $nome) {
  $t = "$cor $nome".ToLower()
  if ($t -match 'transparente|cristal(?!.*(rosa|roxo|vinho|vermelho|azul|verde|laranja|amarelo))') { return '#E2E8F0' }
  if ($t -match 'branco|cashmere') { return '#F8FAFC' }
  if ($t -match 'marfim|baunilha|creme|areia|bege') { return '#EFE6D5' }
  if ($t -match 'preto|onyx') { return '#1E293B' }
  if ($t -match 'cinza|prata|silver') { return '#94A3B8' }
  if ($t -match 'marrom|mocha|caf[ée]|brigadeiro|chocolate') { return '#6B4423' }
  if ($t -match 'rose\s*gold|rosa\s*ouro|cobre') { return '#D48C84' }
  if ($t -match 'dourado|ouro|gold|ocre') { return '#D4A017' }
  if ($t -match 'amarelo.*candy|amarelo.*claro') { return '#FEF08A' }
  if ($t -match 'amarelo') { return '#FACC15' }
  if ($t -match 'p[êe]ssego|mel[ãa]o|coral|salm[ãa]o|blush') { return '#FDA4AF' }
  if ($t -match 'laranja') { return '#F97316' }
  if ($t -match 'vinho|merlot|marsala|cranberry|borgonha') { return '#7F1D3A' }
  if ($t -match 'vermelho') { return '#DC2626' }
  if ($t -match 'magenta|f[úu]csia|ciclame|pink|cereja|framboesa|profundo') { return '#DB2777' }
  if ($t -match 'rosa.*dusk|rosa.*ch[aá]|rosa.*quartz|blossom') { return '#D896A6' }
  if ($t -match 'rosa.*candy|rosa.*claro|rosa') { return '#F472B6' }
  if ($t -match 'lavanda|lil[aá]s') { return '#C4B5FD' }
  if ($t -match 'roxo|violeta|uva|purple|ametista') { return '#6D28D9' }
  if ($t -match 'tiffany|turquesa|acqua|agua|mar') { return '#14B8A6' }
  if ($t -match 'azul.*navy|azul.*escuro|azul.*royal|marinho') { return '#1E3A8A' }
  if ($t -match 'azul.*candy|azul.*baby|azul.*claro|celeste|robin') { return '#7DD3FC' }
  if ($t -match 'azul') { return '#2563EB' }
  if ($t -match 'verde.*floresta|verde.*escuro|selva|esmeralda|pinho') { return '#15803D' }
  if ($t -match 'verde.*eucalipto|s[aá]lvia|laurel|cact|ch[aá]') { return '#6B8E78' }
  if ($t -match 'verde.*menta|verde.*candy|verde.*claro') { return '#86EFAC' }
  if ($t -match 'verde.*lima|c[íi]trico|ma[çc][ãa]|absinto|kiwi') { return '#84CC16' }
  if ($t -match 'verde') { return '#22C55E' }
  return '#CBD5E1'
}

# 1) 3 folhas de fontes (giradas em pé)
$fontMap = @{
  'IMG_7447.jpg' = 'fontes_1_27.jpg'
  'IMG_7448.jpg' = 'fontes_28_55.jpg'
  'IMG_7449.jpg' = 'fontes_56_88.jpg'
}
foreach ($kv in $fontMap.GetEnumerator()) {
  $img = Load-Oriented (Join-Path $srcDir $kv.Key) 'girado_90_antihorario'
  $wb = Find-WhiteBox $img
  $maxW = 1400
  $sc = [Math]::Min(1.0, $maxW / [double]$wb.w)
  $nw = [int]($wb.w * $sc); $nh = [int]($wb.h * $sc)
  $bmp = New-Object System.Drawing.Bitmap($nw, $nh)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, (New-Object System.Drawing.Rectangle(0, 0, $nw, $nh)), (New-Object System.Drawing.Rectangle($wb.x, $wb.y, $wb.w, $wb.h)), [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  Save-Jpg $bmp (Join-Path $fontDir $kv.Value)
  $bmp.Dispose(); $img.Dispose()
}

# 2) Recorte das figuras reais dos produtos (agrupado por página para abrir cada JPG 1 única vez!)
$mapa = Get-Content -Raw 'C:\Users\IZI\.gemini\antigravity-cli\brain\bc07911e-0be7-4db7-853d-c95bbcb49517\scratch\cat_lotes\mapa_recorte.json' | ConvertFrom-Json
$porPag = $mapa | Group-Object pagina_origem
$cortados = 0; $swatches = 0; $cartelasSalvas = 0

foreach ($grp in $porPag) {
  $arq = $grp.Name
  $first = $grp.Group[0]
  $fullPath = Join-Path $srcDir $arq
  if (-not (Test-Path $fullPath)) { continue }

  if ($first.origem_cat -eq 'catalogo_cores_marca') {
    # Salva a cartela real de cores da marca em public/catalogo/cartelas/
    $img = Load-Oriented $fullPath $first.orientacao
    $wb = Find-WhiteBox $img
    $sc = [Math]::Min(1.0, 1100.0 / [double]$wb.w)
    $nw = [int]($wb.w * $sc); $nh = [int]($wb.h * $sc)
    $bmp = New-Object System.Drawing.Bitmap($nw, $nh)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($img, (New-Object System.Drawing.Rectangle(0, 0, $nw, $nh)), (New-Object System.Drawing.Rectangle($wb.x, $wb.y, $wb.w, $wb.h)), [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()
    Save-Jpg $bmp (Join-Path $cartDir $arq)
    $bmp.Dispose(); $img.Dispose()
    $cartelasSalvas++

    foreach ($p in $grp.Group) {
      $hex = Color-Hex $p.cor $p.nome
      Draw-LatexBalloon $hex $p.linha_tipo (Join-Path $prodDir "$($p.codigo).jpg")
      $swatches++
    }
    continue
  }

  # Página de grade de produtos (fotos reais individuais!)
  $img = Load-Oriented $fullPath $first.orientacao
  $wb = Find-WhiteBox $img
  $total = [int]$first.total_pagina
  $isDupla = ($total -gt 16) -or ($first.layout_grade -match 'dupla')

  foreach ($p in $grp.Group) {
    $idx = [int]$p.idx_pagina
    if ($isDupla) {
      # Página dupla (2 páginas de 4x4 lado a lado)
      $halfW = $wb.w / 2.0
      $pagIdx = [int][Math]::Floor($idx / 16)
      $locIdx = $idx % 16
      $cols = 4; $rows = 4
      $col = $locIdx % $cols
      $row = [int][Math]::Floor($locIdx / $cols)
      $ox = $wb.x + ($pagIdx * $halfW)
      $cellW = $halfW / $cols
      $cellH = $wb.h / $rows
      Crop-Square $img ($ox + $col * $cellW + $cellW * 0.04) ($wb.y + $row * $cellH + $cellH * 0.02) ($cellW * 0.92) ($cellH * 0.60) (Join-Path $prodDir "$($p.codigo).jpg")
    } else {
      $cols = if ($first.layout_grade -match '^3x' -or $total -le 9) { 3 } else { 4 }
      $rows = [Math]::Max(1, [int][Math]::Ceiling($total / [double]$cols))
      if ($rows -lt 3 -and $total -gt 4) { $rows = 3 }
      if ($rows -lt 4 -and $total -gt 12) { $rows = 4 }
      $col = $idx % $cols
      $row = [int][Math]::Floor($idx / $cols)
      $cellW = $wb.w / [double]$cols
      $cellH = $wb.h / [double]$rows
      Crop-Square $img ($wb.x + $col * $cellW + $cellW * 0.04) ($wb.y + $row * $cellH + $cellH * 0.02) ($cellW * 0.92) ($cellH * 0.60) (Join-Path $prodDir "$($p.codigo).jpg")
    }
    $cortados++
  }
  $img.Dispose()
}

"Concluido! Fotos reais recortadas: $cortados | Swatches latex: $swatches | Cartelas: $cartelasSalvas | Fontes: 3"
