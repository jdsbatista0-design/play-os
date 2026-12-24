Add-Type -AssemblyName System.Drawing

$cs = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public class PlayPhotoProcessor
{
    public static Bitmap LoadOrientedResized(string path, int maxSide)
    {
        using (var orig = Image.FromFile(path))
        {
            int ori = 1;
            try { ori = orig.GetPropertyItem(274).Value[0]; } catch { }
            bool swap = (ori == 6 || ori == 8);
            int ow = swap ? orig.Height : orig.Width;
            int oh = swap ? orig.Width : orig.Height;
            double sc = Math.Min(1.0, (double)maxSide / Math.Max(ow, oh));
            int nw = Math.Max(1, (int)Math.Round(orig.Width * sc));
            int nh = Math.Max(1, (int)Math.Round(orig.Height * sc));

            var bmp = new Bitmap(nw, nh, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(bmp))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.DrawImage(orig, 0, 0, nw, nh);
            }
            if (ori == 6) bmp.RotateFlip(RotateFlipType.Rotate90FlipNone);
            else if (ori == 3) bmp.RotateFlip(RotateFlipType.Rotate180FlipNone);
            else if (ori == 8) bmp.RotateFlip(RotateFlipType.Rotate270FlipNone);
            return bmp;
        }
    }

    // Detecta o selo Butterfly Festas (borboleta laranja/amarela colada acima do texto azul BUTTERFLY)
    // e substitui pelo selo oficial limpo da Play Balão!
    public static bool ReplaceButterflyWithPlayLogo(Bitmap bmp, Bitmap logoPng)
    {
        int w = bmp.Width, h = bmp.Height;
        var bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        int st = bd.Stride;
        var px = new byte[st * h];
        Marshal.Copy(bd.Scan0, px, 0, px.Length);
        bmp.UnlockBits(bd);

        // Grade grossa de 16x16 px para achar co-ocorrência de azul Butterfly + laranja/amarelo da borboleta
        int cell = Math.Max(8, Math.Min(w, h) / 48);
        int gw = (w + cell - 1) / cell;
        int gh = (h + cell - 1) / cell;
        var blueCnt = new int[gw * gh];
        var orgCnt = new int[gw * gh];

        for (int y = 0; y < h; y++)
        {
            int gy = y / cell;
            for (int x = 0; x < w; x++)
            {
                int o = y * st + x * 3;
                int b = px[o], g = px[o + 1], r = px[o + 2];
                // Azul Butterfly: R 20..95, G 65..145, B 125..215, B > R + 55
                if (b > 120 && b < 225 && r < 105 && g > 55 && g < 155 && (b - r) > 55 && (b - g) > 15)
                {
                    blueCnt[gy * gw + (x / cell)]++;
                }
                // Laranja/amarelo borboleta Butterfly: R > 205, G 115..205, B < 65
                else if (r > 200 && g > 110 && g < 210 && b < 68 && (r - b) > 140)
                {
                    orgCnt[gy * gw + (x / cell)]++;
                }
            }
        }

        // Procura a melhor janela de ~7x5 células onde há laranja na metade superior e azul na metade inferior!
        int bestScore = 0, bestGx = -1, bestGy = -1;
        int winW = Math.Max(4, Math.Min(9, gw / 5));
        int winH = Math.Max(3, Math.Min(7, gh / 6));
        for (int gy = 1; gy <= gh - winH - 1; gy++)
        {
            for (int gx = 1; gx <= gw - winW - 1; gx++)
            {
                int topOrg = 0, botBlue = 0, topBlue = 0;
                int splitY = gy + winH / 2;
                for (int yy = gy; yy < gy + winH; yy++)
                {
                    for (int xx = gx; xx < gx + winW; xx++)
                    {
                        int idx = yy * gw + xx;
                        if (yy <= splitY) { topOrg += orgCnt[idx]; topBlue += blueCnt[idx]; }
                        if (yy >= splitY) { botBlue += blueCnt[idx]; }
                    }
                }
                if (topOrg >= 14 && botBlue >= 18 && (topOrg + topBlue) >= 24)
                {
                    // Exige que o entorno imediato não seja um balão gigante todo azul ou todo laranja
                    int score = Math.Min(topOrg, botBlue) * 3 + Math.Min(topOrg + botBlue, 220);
                    if (score > bestScore)
                    {
                        bestScore = score;
                        bestGx = gx;
                        bestGy = gy;
                    }
                }
            }
        }

        if (bestScore >= 60 && bestGx >= 0)
        {
            // Refina bounding box exato do selo na região encontrada
            int rx1 = Math.Max(0, (bestGx - 1) * cell);
            int ry1 = Math.Max(0, (bestGy - 1) * cell);
            int rx2 = Math.Min(w - 1, (bestGx + winW + 1) * cell);
            int ry2 = Math.Min(h - 1, (bestGy + winH + 1) * cell);

            int minX = rx2, maxX = rx1, minY = ry2, maxY = ry1, hits = 0;
            for (int y = ry1; y <= ry2; y++)
            {
                for (int x = rx1; x <= rx2; x++)
                {
                    int o = y * st + x * 3;
                    int b = px[o], g = px[o + 1], r = px[o + 2];
                    bool isB = (b > 115 && b < 230 && r < 110 && g > 50 && g < 160 && (b - r) > 50);
                    bool isO = (r > 195 && g > 105 && g < 215 && b < 72 && (r - b) > 130);
                    if (isB || isO)
                    {
                        if (x < minX) minX = x; if (x > maxX) maxX = x;
                        if (y < minY) minY = y; if (y > maxY) maxY = y;
                        hits++;
                    }
                }
            }

            int bw = maxX - minX + 1, bh = maxY - minY + 1;
            // O selo Butterfly tem proporção aproximada 1.1:1 a 2.2:1 e largura <= 30% da foto
            if (hits >= 40 && bw >= 28 && bw <= w * 0.34 && bh >= 20 && bh <= h * 0.24)
            {
                int padX = Math.Max(8, (int)(bw * 0.16));
                int padY = Math.Max(8, (int)(bh * 0.20));
                int bx = Math.Max(4, minX - padX);
                int by = Math.Max(4, minY - padY);
                int bW = Math.Min(w - bx - 4, bw + padX * 2);
                int bH = Math.Min(h - by - 4, bh + padY * 2);
                DrawPlayBadge(bmp, logoPng, bx, by, bW, bH);
                return true;
            }
        }
        return false;
    }

    public static void DrawTopPlayStamp(Bitmap bmp, Bitmap logoPng)
    {
        int w = bmp.Width;
        int bW = Math.Max(76, Math.Min(120, (int)(w * 0.19)));
        int bH = (int)(bW * 0.56);
        int bx = (w - bW) / 2;
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            using (var gp = new GraphicsPath())
            {
                gp.AddArc(bx, -bH, bW, bH * 2, 0, 180);
                gp.CloseFigure();
                using (var br = new SolidBrush(Color.FromArgb(245, 255, 255, 255)))
                    g.FillPath(br, gp);
            }
            int lw = (int)(bW * 0.66);
            int lh = (int)(lw * ((double)logoPng.Height / logoPng.Width));
            if (lh > bH - 8) { lh = bH - 8; lw = (int)(lh * ((double)logoPng.Width / logoPng.Height)); }
            g.DrawImage(logoPng, bx + (bW - lw) / 2, 3, lw, lh);
        }
    }

    private static void DrawPlayBadge(Bitmap bmp, Bitmap logoPng, int x, int y, int bw, int bh)
    {
        using (var g = Graphics.FromImage(bmp))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            int r = Math.Min(16, Math.Min(bw, bh) / 3);
            using (var gp = RoundedRect(new Rectangle(x, y, bw, bh), r))
            {
                using (var sh = new SolidBrush(Color.FromArgb(45, 11, 61, 82)))
                {
                    using (var gpSh = RoundedRect(new Rectangle(x + 2, y + 3, bw, bh), r))
                        g.FillPath(sh, gpSh);
                }
                using (var br = new SolidBrush(Color.FromArgb(248, 255, 255, 255)))
                    g.FillPath(br, gp);
                using (var pen = new Pen(Color.FromArgb(140, 11, 61, 82), 1.4f))
                    g.DrawPath(pen, gp);
            }
            int pad = 5;
            double sc = Math.Min((double)(bw - pad * 2) / logoPng.Width, (double)(bh - pad * 2) / logoPng.Height);
            int lw = Math.Max(10, (int)(logoPng.Width * sc));
            int lh = Math.Max(10, (int)(logoPng.Height * sc));
            g.DrawImage(logoPng, x + (bw - lw) / 2, y + (bh - lh) / 2, lw, lh);
        }
    }

    private static GraphicsPath RoundedRect(Rectangle b, int r)
    {
        int d = r * 2;
        var p = new GraphicsPath();
        p.AddArc(b.X, b.Y, d, d, 180, 90);
        p.AddArc(b.Right - d, b.Y, d, d, 270, 90);
        p.AddArc(b.Right - d, b.Bottom - d, d, d, 0, 90);
        p.AddArc(b.X, b.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    public static void SaveJpg(Bitmap bmp, string path, long quality)
    {
        ImageCodecInfo jpg = null;
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") { jpg = c; break; }
        using (var ep = new EncoderParameters(1))
        {
            ep.Param[0] = new EncoderParameter(Encoder.Quality, quality);
            bmp.Save(path, jpg, ep);
        }
    }
}
"@

Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing

$srcRoot = 'C:\Users\IZI\play-os\fotos_reais_catalogo\decoracoes\FOTOS'
$dstDecor = 'C:\Users\IZI\play-os\public\catalogo\decoracoes'
$dstProd = 'C:\Users\IZI\play-os\public\catalogo\prod'
$logoPath = 'C:\Users\IZI\play-os\src\d6b0bbb8c3bf3018877f56d4aa5cfdbc05009cde-logo.png'
$manifestPath = 'C:\Users\IZI\.gemini\antigravity-cli\brain\bc07911e-0be7-4db7-853d-c95bbcb49517\scratch\manifesto_acervo.json'

New-Item -ItemType Directory -Force $dstDecor | Out-Null
New-Item -ItemType Directory -Force $dstProd | Out-Null

$logo = New-Object System.Drawing.Bitmap($logoPath)
$exts = @('.jpg', '.jpeg', '.png', '.webp')
$files = Get-ChildItem $srcRoot -Recurse -File | Where-Object { $exts -contains $_.Extension.ToLowerInvariant() } | Sort-Object FullName

$seenHash = @{}
$manifest = New-Object System.Collections.ArrayList
$idxDecor = 0
$idxProd = 0
$replacedCount = 0
$skippedDup = 0

foreach ($f in $files) {
  $rel = $f.FullName.Substring($srcRoot.Length + 1).Replace('\', '/')
  $pasta = [System.IO.Path]::GetDirectoryName($rel)
  if ($null -eq $pasta) { $pasta = '' } else { $pasta = $pasta.Replace('\', '/') }

  # Ignora fotos de clientes pessoais / rolezando que não são produtos nem catálogo
  if ($pasta -match '^(CLIENTES|Rolezando Curitiba)') { continue }

  $sha = (Get-FileHash -Algorithm MD5 -Path $f.FullName).Hash
  if ($seenHash.ContainsKey($sha)) { $skippedDup++; continue }
  $seenHash[$sha] = $rel

  # Classifica se é PRODUTO INDIVIDUAL (Vitrine) ou DECORAÇÃO/ARRANJO
  $isProduto = ($pasta -match '^(KALISAN|Celebratoon|DECORADOS BLACK FRIDAY|DESCARTÁVEIS|lança-confete|COR NOVA|GÁS QUALATEX|Pegue e monte/Boleiras)')

  try {
    $bmp = [PlayPhotoProcessor]::LoadOrientedResized($f.FullName, 740)
    $hadBf = [PlayPhotoProcessor]::ReplaceButterflyWithPlayLogo($bmp, $logo)
    if ($hadBf) { $replacedCount++ }
    elseif (-not $isProduto) {
      # Em fotos reais de decoração sem selo Butterfly, aplica o selo discreto Play Balão no topo (padrão oficial!)
      [PlayPhotoProcessor]::DrawTopPlayStamp($bmp, $logo)
    }

    if ($isProduto) {
      $idxProd++
      $outName = ('REALP-{0:D3}.jpg' -f $idxProd)
      $outFull = Join-Path $dstProd $outName
      $urlRel = "/catalogo/prod/$outName"
    } else {
      $idxDecor++
      $outName = ('REALD-{0:D3}.jpg' -f $idxDecor)
      $outFull = Join-Path $dstDecor $outName
      $urlRel = "/catalogo/decoracoes/$outName"
    }

    [PlayPhotoProcessor]::SaveJpg($bmp, $outFull, 84)
    $bmp.Dispose()

    [void]$manifest.Add([PSCustomObject]@{
      tipo = if ($isProduto) { 'produto' } else { 'decoracao' }
      pasta = $pasta
      arquivo = $f.Name
      rel = $rel
      url = $urlRel
      outName = $outName
      substituiu_butterfly = $hadBf
    })
  } catch {
    Write-Warning "Falha em $rel : $_"
  }
}

$logo.Dispose()
$manifest | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $manifestPath
Write-Host "PROCESSAMENTO CONCLUIDO! Decoracoes reais: $idxDecor | Produtos reais: $idxProd | Selos Butterfly trocados por Play Balao: $replacedCount | Duplicadas ignoradas: $skippedDup"
