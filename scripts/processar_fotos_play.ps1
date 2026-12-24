Add-Type -AssemblyName System.Drawing

$cs = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public class PlayPhotoProcessorV3
{
    private const int TW = 28;
    private const int TH = 20;
    private static double[] tR = new double[TW * TH];
    private static double[] tG = new double[TW * TH];
    private static double[] tB = new double[TW * TH];
    private static byte[] tCls = new byte[TW * TH]; // 0=bg, 1=azul BF, 2=ouro BF, 3=branco contorno
    private static double meanTR, meanTG, meanTB, normTR, normTG, normTB;
    private static int maskCount = 0;

    public static void InitTemplate(string templatePath)
    {
        using (var raw = new Bitmap(templatePath))
        using (var small = new Bitmap(TW, TH, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(small))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(raw, 0, 0, TW, TH);
            }
            maskCount = 0;
            double sR = 0, sG = 0, sB = 0;
            for (int y = 0; y < TH; y++)
            {
                for (int x = 0; x < TW; x++)
                {
                    int i = y * TW + x;
                    var c = small.GetPixel(x, y);
                    tR[i] = c.R; tG[i] = c.G; tB[i] = c.B;
                    bool isBlue = (c.R >= 40 && c.R <= 135 && c.G >= 65 && c.G <= 155 && c.B >= 105 && c.B <= 195 && (c.B - c.R) >= 28);
                    bool isGold = (c.R >= 195 && c.G >= 125 && c.G <= 232 && c.B <= 105 && (c.R - c.B) >= 100);
                    bool isWhite = (c.R >= 228 && c.G >= 228 && c.B >= 228);
                    if (isBlue) { tCls[i] = 1; maskCount++; sR += c.R; sG += c.G; sB += c.B; }
                    else if (isGold) { tCls[i] = 2; maskCount++; sR += c.R; sG += c.G; sB += c.B; }
                    else if (isWhite) { tCls[i] = 3; maskCount++; sR += c.R; sG += c.G; sB += c.B; }
                    else { tCls[i] = 0; }
                }
            }
            meanTR = sR / Math.Max(1, maskCount);
            meanTG = sG / Math.Max(1, maskCount);
            meanTB = sB / Math.Max(1, maskCount);
            double nR = 0, nG = 0, nB = 0;
            for (int i = 0; i < TW * TH; i++)
            {
                if (tCls[i] == 0) continue;
                double dR = tR[i] - meanTR, dG = tG[i] - meanTG, dB = tB[i] - meanTB;
                nR += dR * dR; nG += dG * dG; nB += dB * dB;
            }
            normTR = Math.Sqrt(nR) + 1e-6;
            normTG = Math.Sqrt(nG) + 1e-6;
            normTB = Math.Sqrt(nB) + 1e-6;
        }
    }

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

    private static double EvalTemplateNCC(byte[] px, int w, int h, int st, int x0, int y0, int bw, int bh, out double colorMatch, out double whiteMatch)
    {
        colorMatch = 0;
        whiteMatch = 0;
        if (x0 < 0 || y0 < 0 || x0 + bw >= w || y0 + bh >= h || bw < 20 || bh < 13) return -1;

        double sR = 0, sG = 0, sB = 0;
        var pR = new double[TW * TH];
        var pG = new double[TW * TH];
        var pB = new double[TW * TH];
        int colorTot = 0, colorHit = 0;
        int whiteTot = 0, whiteHit = 0;

        for (int ty = 0; ty < TH; ty++)
        {
            int py = y0 + (int)((ty + 0.5) * bh / TH);
            int rowOff = py * st;
            for (int tx = 0; tx < TW; tx++)
            {
                int i = ty * TW + tx;
                byte cls = tCls[i];
                if (cls == 0) continue;
                int pxX = x0 + (int)((tx + 0.5) * bw / TW);
                int o = rowOff + pxX * 3;
                int b = px[o], g = px[o + 1], r = px[o + 2];
                pR[i] = r; pG[i] = g; pB[i] = b;
                sR += r; sG += g; sB += b;
                if (cls == 1)
                {
                    colorTot++;
                    if (b > r + 18 && b >= 85 && r <= 160) colorHit++;
                }
                else if (cls == 2)
                {
                    colorTot++;
                    if (r >= 165 && g >= 105 && r > b + 58) colorHit++;
                }
                else if (cls == 3)
                {
                    whiteTot++;
                    if (r >= 175 && g >= 175 && b >= 175) whiteHit++;
                }
            }
        }
        colorMatch = colorTot > 0 ? (double)colorHit / colorTot : 0;
        whiteMatch = whiteTot > 0 ? (double)whiteHit / whiteTot : 0;
        if (colorMatch < 0.34) return -1;

        double mR = sR / maskCount, mG = sG / maskCount, mB = sB / maskCount;
        double dotR = 0, dotG = 0, dotB = 0;
        double nR = 0, nG = 0, nB = 0;
        for (int i = 0; i < TW * TH; i++)
        {
            if (tCls[i] == 0) continue;
            double dR = pR[i] - mR, dG = pG[i] - mG, dB = pB[i] - mB;
            double eR = tR[i] - meanTR, eG = tG[i] - meanTG, eB = tB[i] - meanTB;
            dotR += dR * eR; dotG += dG * eG; dotB += dB * eB;
            nR += dR * dR; nG += dG * dG; nB += dB * dB;
        }
        if (nR < 150 || nG < 150 || nB < 150) return -1;
        double nccR = dotR / (Math.Sqrt(nR) * normTR);
        double nccG = dotG / (Math.Sqrt(nG) * normTG);
        double nccB = dotB / (Math.Sqrt(nB) * normTB);
        return (nccR + nccG + nccB) / 3.0;
    }

    // Roda ate 3 passadas para pegar TODOS os stickers Butterfly (grandes, medios, pequenos e multiplos na mesma foto!)
    public static int ReplaceAllButterfly(Bitmap bmp, Bitmap logoPng, out double maxScore, out string rectsOut)
    {
        maxScore = 0;
        var foundRects = new List<Rectangle>();
        rectsOut = "";
        int[] widths = new int[] { 24, 30, 37, 45, 55, 68, 84, 104, 128, 160, 200 };

        for (int pass = 0; pass < 3; pass++)
        {
            int w = bmp.Width, h = bmp.Height;
            var bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            int st = bd.Stride;
            var px = new byte[st * h];
            Marshal.Copy(bd.Scan0, px, 0, px.Length);
            bmp.UnlockBits(bd);

            int cell = Math.Max(6, Math.Min(w, h) / 72);
            int gw = (w + cell - 1) / cell;
            int gh = (h + cell - 1) / cell;
            var blueCnt = new int[gw * gh];
            var goldCnt = new int[gw * gh];

            for (int y = 0; y < h; y++)
            {
                int gy = y / cell;
                int rowOff = y * st;
                for (int x = 0; x < w; x++)
                {
                    int o = rowOff + x * 3;
                    int b = px[o], g = px[o + 1], r = px[o + 2];
                    if (r >= 38 && r <= 145 && g >= 60 && g <= 165 && b >= 95 && b <= 205 && (b - r) >= 24 && (b - g) >= 10)
                    {
                        blueCnt[gy * gw + (x / cell)]++;
                    }
                    else if (r >= 185 && g >= 115 && g <= 238 && b <= 115 && (r - b) >= 85)
                    {
                        goldCnt[gy * gw + (x / cell)]++;
                    }
                }
            }

            // Coleta candidatos com score local de co-ocorrencia azul+ouro
            var rawCands = new List<Tuple<int, Point>>();
            for (int gy = 1; gy < gh - 1; gy++)
            {
                for (int gx = 1; gx < gw - 1; gx++)
                {
                    int bSum = 0, gSum = 0;
                    for (int dy = -2; dy <= 2; dy++)
                    {
                        int yy = gy + dy; if (yy < 0 || yy >= gh) continue;
                        for (int dx = -2; dx <= 2; dx++)
                        {
                            int xx = gx + dx; if (xx < 0 || xx >= gw) continue;
                            bSum += blueCnt[yy * gw + xx];
                            gSum += goldCnt[yy * gw + xx];
                        }
                    }
                    if (bSum >= 5 && gSum >= 5)
                    {
                        int cx = gx * cell + cell / 2;
                        int cy = gy * cell + cell / 2;
                        // Ignora areas ja substituidas nesta foto
                        bool ja = false;
                        foreach (var rPrev in foundRects)
                        {
                            if (rPrev.Contains(cx, cy)) { ja = true; break; }
                        }
                        if (!ja) rawCands.Add(Tuple.Create(Math.Min(bSum, gSum), new Point(cx, cy)));
                    }
                }
            }
            if (rawCands.Count == 0) break;

            // Ordena pelos picos mais fortes e faz non-max suppression (espacamento 14px, max 45 candidatos)
            rawCands.Sort((a, b) => b.Item1.CompareTo(a.Item1));
            var pruned = new List<Point>();
            foreach (var it in rawCands)
            {
                var pt = it.Item2;
                bool perto = false;
                foreach (var p2 in pruned)
                {
                    if (Math.Abs(pt.X - p2.X) < 14 && Math.Abs(pt.Y - p2.Y) < 12) { perto = true; break; }
                }
                if (!perto)
                {
                    pruned.Add(pt);
                    if (pruned.Count >= 45) break;
                }
            }

            double bestNcc = -1, bestCm = 0, bestWm = 0;
            int bestX = 0, bestY = 0, bestW = 0, bestH = 0;

            foreach (var pt in pruned)
            {
                foreach (int bw in widths)
                {
                    if (bw > w * 0.45) continue;
                    int bh = (int)Math.Round(bw / 1.448);
                    int step = Math.Max(3, bw / 7);
                    for (int dy = -bh / 2; dy <= bh / 2; dy += step)
                    {
                        for (int dx = -bw / 2; dx <= bw / 2; dx += step)
                        {
                            int x0 = pt.X - bw / 2 + dx;
                            int y0 = pt.Y - bh / 2 + dy;
                            double cm, wm;
                            double ncc = EvalTemplateNCC(px, w, h, st, x0, y0, bw, bh, out cm, out wm);
                            if (ncc > bestNcc)
                            {
                                bestNcc = ncc; bestCm = cm; bestWm = wm;
                                bestX = x0; bestY = y0; bestW = bw; bestH = bh;
                            }
                        }
                    }
                }
            }

            if (pass == 0 && bestNcc > maxScore) maxScore = bestNcc;
            if (bestNcc < 0.42) break;

            // Refinamento fino
            int fX = bestX, fY = bestY, fW = bestW, fH = bestH;
            int dwMax = Math.Max(5, bestW / 6);
            int dwStep = Math.Max(2, bestW / 18);
            for (int dw = -dwMax; dw <= dwMax; dw += dwStep)
            {
                int bw = bestW + dw;
                if (bw < 20 || bw > w * 0.48) continue;
                int bh = (int)Math.Round(bw / 1.448);
                int step = Math.Max(1, bw / 24);
                int rng = Math.Max(4, bw / 7);
                for (int dy = -rng; dy <= rng; dy += step)
                {
                    for (int dx = -rng; dx <= rng; dx += step)
                    {
                        int x0 = bestX + (bestW - bw) / 2 + dx;
                        int y0 = bestY + (bestH - bh) / 2 + dy;
                        double cm, wm;
                        double ncc = EvalTemplateNCC(px, w, h, st, x0, y0, bw, bh, out cm, out wm);
                        if (ncc > bestNcc)
                        {
                            bestNcc = ncc; bestCm = cm; bestWm = wm;
                            fX = x0; fY = y0; fW = bw; fH = bh;
                        }
                    }
                }
            }

            if (pass == 0 && bestNcc > maxScore) maxScore = bestNcc;
            // Regra de ouro anti-falso-positivo:
            // - Alta confianca (NCC >= 0.62 e cm >= 0.34): aceita direto (inclusive semitransparente/fachada)
            // - Media confianca (NCC >= 0.495 e cm >= 0.44): exige contorno branco real do sticker (wm >= 0.48)!
            //   Isso bloqueia coroas douradas e textos sobre balao azul, enquanto pega 100% dos selinhos pequenos!
            bool okMatch = (bestNcc >= 0.67 && bestCm >= 0.36) || (bestNcc >= 0.495 && bestCm >= 0.44 && bestWm >= 0.48);
            if (okMatch)
            {
                var rect = new Rectangle(fX, fY, fW, fH);
                foundRects.Add(rect);
                // Na 1a ocorrencia poe o selinho Play Balao limpo; se houver 2a/3a marca d'agua na mesma foto, so apaga por inpainting para nao poluir!
                ApplyCleanInpaintAndLogo(bmp, logoPng, px, w, h, st, rect, pass == 0);
            }
            else
            {
                break;
            }
        }

        if (foundRects.Count > 0)
        {
            var parts = new List<string>();
            foreach (var r in foundRects) parts.Add(r.X + "," + r.Y + "," + r.Width + "x" + r.Height);
            rectsOut = string.Join(";", parts);
        }
        return foundRects.Count;
    }

    private static void ApplyCleanInpaintAndLogo(Bitmap bmp, Bitmap logoPng, byte[] px, int w, int h, int st, Rectangle rect, bool drawLogo)
    {
        int pad = Math.Max(2, rect.Width / 22);
        int x1 = Math.Max(1, rect.X - pad);
        int y1 = Math.Max(1, rect.Y - pad);
        int x2 = Math.Min(w - 2, rect.Right + pad);
        int y2 = Math.Min(h - 2, rect.Bottom + pad);
        int rw = x2 - x1 + 1;
        int rh = y2 - y1 + 1;

        var topR = new double[rw]; var topG = new double[rw]; var topB = new double[rw];
        var botR = new double[rw]; var botG = new double[rw]; var botB = new double[rw];
        var lftR = new double[rh]; var lftG = new double[rh]; var lftB = new double[rh];
        var rgtR = new double[rh]; var rgtG = new double[rh]; var rgtB = new double[rh];

        for (int i = 0; i < rw; i++)
        {
            int sx = x1 + i;
            int ty = Math.Max(0, y1 - 3);
            int by = Math.Min(h - 1, y2 + 3);
            int ot = ty * st + sx * 3; int ob = by * st + sx * 3;
            topB[i] = px[ot]; topG[i] = px[ot + 1]; topR[i] = px[ot + 2];
            botB[i] = px[ob]; botG[i] = px[ob + 1]; botR[i] = px[ob + 2];
        }
        for (int j = 0; j < rh; j++)
        {
            int sy = y1 + j;
            int lx = Math.Max(0, x1 - 3);
            int rx = Math.Min(w - 1, x2 + 3);
            int ol = sy * st + lx * 3; int orr = sy * st + rx * 3;
            lftB[j] = px[ol]; lftG[j] = px[ol + 1]; lftR[j] = px[ol + 2];
            rgtB[j] = px[orr]; rgtG[j] = px[orr + 1]; rgtR[j] = px[orr + 2];
        }

        var bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadWrite, PixelFormat.Format24bppRgb);
        var outPx = new byte[st * h];
        Marshal.Copy(bd.Scan0, outPx, 0, outPx.Length);

        for (int j = 0; j < rh; j++)
        {
            double v = (double)j / Math.Max(1, rh - 1);
            double edgeY = Math.Min(j, rh - 1 - j);
            for (int i = 0; i < rw; i++)
            {
                double u = (double)i / Math.Max(1, rw - 1);
                double edgeX = Math.Min(i, rw - 1 - i);
                double dEdge = Math.Min(edgeX, edgeY);
                double alpha = Math.Min(1.0, (dEdge + 1.0) / 4.0);

                double wL = 1.0 / (u + 0.08), wR = 1.0 / (1.0 - u + 0.08);
                double wT = 1.0 / (v + 0.08), wB = 1.0 / (1.0 - v + 0.08);
                double wSum = wL + wR + wT + wB;

                double rFill = (wL * lftR[j] + wR * rgtR[j] + wT * topR[i] + wB * botR[i]) / wSum;
                double gFill = (wL * lftG[j] + wR * rgtG[j] + wT * topG[i] + wB * botG[i]) / wSum;
                double bFill = (wL * lftB[j] + wR * rgtB[j] + wT * topB[i] + wB * botB[i]) / wSum;

                int o = (y1 + j) * st + (x1 + i) * 3;
                outPx[o]     = (byte)Math.Max(0, Math.Min(255, outPx[o] * (1 - alpha) + bFill * alpha));
                outPx[o + 1] = (byte)Math.Max(0, Math.Min(255, outPx[o + 1] * (1 - alpha) + gFill * alpha));
                outPx[o + 2] = (byte)Math.Max(0, Math.Min(255, outPx[o + 2] * (1 - alpha) + rFill * alpha));
            }
        }
        Marshal.Copy(outPx, 0, bd.Scan0, outPx.Length);
        bmp.UnlockBits(bd);

        if (drawLogo)
        {
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                double maxW = Math.Min(rect.Width * 0.90, 96.0);
                double maxH = Math.Min(rect.Height * 0.92, 66.0);
                double sc = Math.Min(maxW / logoPng.Width, maxH / logoPng.Height);
                int lw = Math.Max(20, (int)Math.Round(logoPng.Width * sc));
                int lh = Math.Max(16, (int)Math.Round(logoPng.Height * sc));
                int lx = rect.X + (rect.Width - lw) / 2;
                int ly = rect.Y + (rect.Height - lh) / 2;

                using (var gp = new GraphicsPath())
                {
                    int padH = Math.Max(3, lw / 12);
                    gp.AddEllipse(lx - padH, ly - padH, lw + padH * 2, lh + padH * 2);
                    using (var pgb = new PathGradientBrush(gp))
                    {
                        pgb.CenterColor = Color.FromArgb(145, 255, 255, 255);
                        pgb.SurroundColors = new Color[] { Color.FromArgb(0, 255, 255, 255) };
                        g.FillPath(pgb, gp);
                    }
                }
                g.DrawImage(logoPng, lx, ly, lw, lh);
            }
        }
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
$tplPath = 'C:\Users\IZI\play-os\fotos_reais_catalogo\template_bf.png'
$manifestPath = 'C:\Users\IZI\.gemini\antigravity-cli\brain\bc07911e-0be7-4db7-853d-c95bbcb49517\scratch\manifesto_acervo.json'

New-Item -ItemType Directory -Force $dstDecor | Out-Null
New-Item -ItemType Directory -Force $dstProd | Out-Null

Get-ChildItem $dstDecor -Filter 'REALD-*.jpg' -ErrorAction SilentlyContinue | Remove-Item -Force
Get-ChildItem $dstProd -Filter 'REALP-*.jpg' -ErrorAction SilentlyContinue | Remove-Item -Force

[PlayPhotoProcessorV3]::InitTemplate($tplPath)
$logo = New-Object System.Drawing.Bitmap($logoPath)
$exts = @('.jpg', '.jpeg', '.png', '.webp')
$files = Get-ChildItem $srcRoot -Recurse -File | Where-Object { $exts -contains $_.Extension.ToLowerInvariant() } | Sort-Object FullName

$seenHash = @{}
$manifest = New-Object System.Collections.ArrayList
$idxDecor = 0
$idxProd = 0
$replacedPhotos = 0
$replacedStamps = 0
$skippedDup = 0
$skippedCatalogSheets = 0

foreach ($f in $files) {
  $rel = $f.FullName.Substring($srcRoot.Length + 1).Replace('\', '/')
  $pasta = [System.IO.Path]::GetDirectoryName($rel)
  if ($null -eq $pasta) { $pasta = '' } else { $pasta = $pasta.Replace('\', '/') }

  if ($pasta -match '^(CLIENTES|Rolezando Curitiba)') { continue }
  if ($f.Name -match 'cat[aá]logo') { $skippedCatalogSheets++; continue }

  $sha = (Get-FileHash -Algorithm MD5 -Path $f.FullName).Hash
  if ($seenHash.ContainsKey($sha)) { $skippedDup++; continue }
  $seenHash[$sha] = $rel

  $isProduto = ($pasta -match '^(KALISAN|Celebratoon|DECORADOS BLACK FRIDAY|DESCARTÁVEIS|lança-confete|COR NOVA|GÁS QUALATEX|Pegue e monte/Boleiras)') -or ($f.Name -match '^l[aá]tex borboletas')

  try {
    $bmp = [PlayPhotoProcessorV3]::LoadOrientedResized($f.FullName, 740)
    $score = 0.0
    $rects = ''
    $cnt = [PlayPhotoProcessorV3]::ReplaceAllButterfly($bmp, $logo, [ref]$score, [ref]$rects)
    if ($cnt -gt 0) { $replacedPhotos++; $replacedStamps += $cnt }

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

    [PlayPhotoProcessorV3]::SaveJpg($bmp, $outFull, 85)
    $bmp.Dispose()

    [void]$manifest.Add([PSCustomObject]@{
      tipo = if ($isProduto) { 'produto' } else { 'decoracao' }
      pasta = $pasta
      arquivo = $f.Name
      rel = $rel
      url = $urlRel
      outName = $outName
      substituiu_butterfly = ($cnt -gt 0)
      qtd_selos = $cnt
      ncc = [Math]::Round($score, 3)
      rect = $rects
    })
  } catch {
    Write-Warning "Falha em $rel : $_"
  }
}

$logo.Dispose()
$manifest | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $manifestPath
Write-Host "PROCESSAMENTO V3 CONCLUIDO! Decoracoes reais: $idxDecor | Produtos reais: $idxProd | Fotos com Butterfly removida: $replacedPhotos ($replacedStamps selos) | Folhas catalogo ignoradas: $skippedCatalogSheets | Duplicadas: $skippedDup"
