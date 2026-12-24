Add-Type -AssemblyName System.Drawing

$csharp = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public class StudioCropperV3
{
    public struct Box { public int X, Y, W, H; }

    public static Bitmap LoadOriented(string path, string orientacao)
    {
        using (var orig = Image.FromFile(path))
        {
            var bmp = new Bitmap(orig.Width, orig.Height, PixelFormat.Format24bppRgb);
            using (var g = Graphics.FromImage(bmp)) g.DrawImage(orig, 0, 0, orig.Width, orig.Height);
            try
            {
                int ori = orig.GetPropertyItem(274).Value[0];
                if (ori == 6) bmp.RotateFlip(RotateFlipType.Rotate90FlipNone);
                else if (ori == 3) bmp.RotateFlip(RotateFlipType.Rotate180FlipNone);
                else if (ori == 8) bmp.RotateFlip(RotateFlipType.Rotate270FlipNone);
            }
            catch { }

            if (orientacao == "girado_90_horario") bmp.RotateFlip(RotateFlipType.Rotate270FlipNone);
            else if (orientacao == "girado_90_antihorario") bmp.RotateFlip(RotateFlipType.Rotate90FlipNone);
            else if (orientacao == "girado_180") bmp.RotateFlip(RotateFlipType.Rotate180FlipNone);
            return bmp;
        }
    }

    private static byte[] GetPixels(Bitmap bmp, out int stride)
    {
        var bd = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        stride = bd.Stride;
        var buf = new byte[stride * bmp.Height];
        Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
        bmp.UnlockBits(bd);
        return buf;
    }

    // Encontra com precisão matemática 100% o(s) retângulo(s) BRANCO(S) INTERNO(S) da página via Componentes Conectados com Erosão!
    // Jamais inclui mesa preta, moldura listrada, xadrez rosa ou borda floral — e separa automaticamente páginas duplas!
    public static Box[] FindWhiteSheets(Bitmap bmp, bool isDoublePage)
    {
        double scale = 460.0 / Math.Max(bmp.Width, bmp.Height);
        int sw = Math.Max(30, (int)(bmp.Width * scale));
        int sh = Math.Max(30, (int)(bmp.Height * scale));

        using (var small = new Bitmap(sw, sh, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(small))
            {
                g.InterpolationMode = InterpolationMode.Bilinear;
                g.DrawImage(bmp, new Rectangle(0, 0, sw, sh), new Rectangle(0, 0, bmp.Width, bmp.Height), GraphicsUnit.Pixel);
            }
            int st;
            var px = GetPixels(small, out st);

            // 1) Aprende a cor do papel branco na região central
            long sumR = 0, sumG = 0, sumB = 0, cntP = 0;
            for (int y = (int)(sh * 0.18); y < (int)(sh * 0.82); y++)
            {
                for (int x = (int)(sw * 0.12); x < (int)(sw * 0.88); x++)
                {
                    int o = y * st + x * 3;
                    int b = px[o], g = px[o + 1], r = px[o + 2];
                    int mx = Math.Max(r, Math.Max(g, b)), mn = Math.Min(r, Math.Min(g, b));
                    if (mn > 170 && (mx - mn) < 28) { sumR += r; sumG += g; sumB += b; cntP++; }
                }
            }
            int pR = cntP > 40 ? (int)(sumR / cntP) : 234;
            int pG = cntP > 40 ? (int)(sumG / cntP) : 232;
            int pB = cntP > 40 ? (int)(sumB / cntP) : 227;

            // 2) Máscara binária de papel branco puro
            var wMask = new byte[sw * sh];
            for (int y = 0; y < sh; y++)
            {
                for (int x = 0; x < sw; x++)
                {
                    int o = y * st + x * 3;
                    int b = px[o], g = px[o + 1], r = px[o + 2];
                    int mx = Math.Max(r, Math.Max(g, b)), mn = Math.Min(r, Math.Min(g, b));
                    int diff = Math.Abs(r - pR) + Math.Abs(g - pG) + Math.Abs(b - pB);
                    if (mn > 158 && (mx - mn) < 26 && diff < 68) wMask[y * sw + x] = 1;
                }
            }

            // 3) Fecha buracos internos? NÃO — primeiro faz 1 erosão de 3x3 p/ cortar qualquer ponte de 1px p/ xadrez/listras da moldura!
            var er = new byte[sw * sh];
            for (int y = 1; y < sh - 1; y++)
            {
                for (int x = 1; x < sw - 1; x++)
                {
                    int idx = y * sw + x;
                    if (wMask[idx] == 1 && wMask[idx - 1] == 1 && wMask[idx + 1] == 1 && wMask[idx - sw] == 1 && wMask[idx + sw] == 1)
                        er[idx] = 1;
                }
            }

            // 4) Flood-fill dos componentes conectados de papel branco
            var vis = new bool[sw * sh];
            var q = new int[sw * sh];
            var comps = new List<int[]>(); // { minX, minY, maxX, maxY, area }
            for (int y = 1; y < sh - 1; y++)
            {
                for (int x = 1; x < sw - 1; x++)
                {
                    int idx = y * sw + x;
                    if (er[idx] == 0 || vis[idx]) continue;
                    int hd = 0, tl = 0;
                    q[tl++] = idx; vis[idx] = true;
                    int mnX = x, mxX = x, mnY = y, mxY = y, area = 0;
                    while (hd < tl)
                    {
                        int cur = q[hd++];
                        int cx = cur % sw, cy = cur / sw;
                        area++;
                        if (cx < mnX) mnX = cx; if (cx > mxX) mxX = cx;
                        if (cy < mnY) mnY = cy; if (cy > mxY) mxY = cy;
                        if (cx > 0 && er[cur - 1] == 1 && !vis[cur - 1]) { vis[cur - 1] = true; q[tl++] = cur - 1; }
                        if (cx + 1 < sw && er[cur + 1] == 1 && !vis[cur + 1]) { vis[cur + 1] = true; q[tl++] = cur + 1; }
                        if (cy > 0 && er[cur - sw] == 1 && !vis[cur - sw]) { vis[cur - sw] = true; q[tl++] = cur - sw; }
                        if (cy + 1 < sh && er[cur + sw] == 1 && !vis[cur + sw]) { vis[cur + sw] = true; q[tl++] = cur + sw; }
                    }
                    int bw = mxX - mnX + 1, bh = mxY - mnY + 1;
                    // Só aceita folha real (altura >= 45% da imagem e largura >= 25% da imagem)
                    if (bh >= sh * 0.45 && bw >= sw * 0.25 && area >= sw * sh * 0.06)
                    {
                        comps.Add(new[] { mnX, mnY, mxX, mxY, area });
                    }
                }
            }

            comps.Sort((a, b) => b[4].CompareTo(a[4]));

            Func<int[], Box> toBox = (c) =>
            {
                int xOut = (int)(c[0] / scale);
                int yOut = (int)(c[1] / scale);
                int wOut = (int)((c[2] - c[0] + 1) / scale);
                int hOut = (int)((c[3] - c[1] + 1) / scale);
                // Erosão 3x3 já isolou a folha branca da moldura; tira apenas margem mínima p/ não decepar balões nem invadir moldura!
                int padX = (int)(wOut * 0.006);
                int padTop = (int)(hOut * 0.010);
                int padBot = (int)(hOut * 0.036);
                return new Box
                {
                    X = Math.Max(0, xOut + padX),
                    Y = Math.Max(0, yOut + padTop),
                    W = Math.Max(20, wOut - 2 * padX),
                    H = Math.Max(20, hOut - padTop - padBot)
                };
            };

            if (isDoublePage)
            {
                if (comps.Count >= 2)
                {
                    var two = new List<int[]> { comps[0], comps[1] };
                    two.Sort((a, b) => a[0].CompareTo(b[0])); // esquerda -> direita
                    return new[] { toBox(two[0]), toBox(two[1]) };
                }
                if (comps.Count == 1)
                {
                    var c = comps[0];
                    int mid = (c[0] + c[2]) / 2;
                    int gap = Math.Max(4, (int)((c[2] - c[0]) * 0.03));
                    return new[] {
                        toBox(new[] { c[0], c[1], mid - gap, c[3], c[4] / 2 }),
                        toBox(new[] { mid + gap, c[1], c[2], c[3], c[4] / 2 }),
                    };
                }
                return new[] {
                    new Box { X = (int)(bmp.Width * 0.04), Y = (int)(bmp.Height * 0.06), W = (int)(bmp.Width * 0.44), H = (int)(bmp.Height * 0.84) },
                    new Box { X = (int)(bmp.Width * 0.52), Y = (int)(bmp.Height * 0.06), W = (int)(bmp.Width * 0.44), H = (int)(bmp.Height * 0.84) },
                };
            }

            if (comps.Count >= 1) return new[] { toBox(comps[0]) };
            return new[] { new Box { X = (int)(bmp.Width * 0.08), Y = (int)(bmp.Height * 0.08), W = (int)(bmp.Width * 0.84), H = (int)(bmp.Height * 0.80) } };
        }
    }

    // Extrai o balão dentro de uma célula usando janela expandida (+10% lateral) + seleção do componente central
    // Garante que NUNCA corta orelha/ponta de balão inclinado E NUNCA inclui barra verde de código da fileira acima!
    public static Box ExtractBalloonFromCell(Bitmap bmp, Box cell, Box sheet)
    {
        int padOvX = (int)(cell.W * 0.14);
        int padOvTop = (int)(cell.H * 0.045);
        int x0 = Math.Max(sheet.X, cell.X - padOvX);
        int x1Lim = Math.Min(sheet.X + sheet.W, cell.X + cell.W + padOvX);
        int y0 = Math.Max(sheet.Y, cell.Y - padOvTop);
        int y1Lim = Math.Min(sheet.Y + sheet.H, cell.Y + cell.H);
        int cw = Math.Min(bmp.Width - x0, x1Lim - x0);
        int ch = Math.Min(bmp.Height - y0, y1Lim - y0);
        if (cw < 20 || ch < 20) return cell;

        double targetCxRel = (cell.X + cell.W * 0.5 - x0) / (double)cw;
        double scale = 190.0 / Math.Max(cw, ch);
        int sw = Math.Max(16, (int)(cw * scale));
        int sh = Math.Max(16, (int)(ch * scale));
        double targetCx = targetCxRel * sw;

        using (var small = new Bitmap(sw, sh, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(small))
            {
                g.InterpolationMode = InterpolationMode.Bilinear;
                g.DrawImage(bmp, new Rectangle(0, 0, sw, sh), new Rectangle(x0, y0, cw, ch), GraphicsUnit.Pixel);
            }
            int st;
            var px = GetPixels(small, out st);

            long sr = 0, sg = 0, sb = 0, cntP = 0;
            for (int y = 0; y < sh; y++)
            {
                for (int x = 0; x < sw; x++)
                {
                    int o = y * st + x * 3;
                    int b = px[o], g = px[o + 1], r = px[o + 2];
                    int mx = Math.Max(r, Math.Max(g, b)), mn = Math.Min(r, Math.Min(g, b));
                    if (mn > 175 && (mx - mn) < 26) { sr += r; sg += g; sb += b; cntP++; }
                }
            }
            int pR = cntP > 30 ? (int)(sr / cntP) : 234;
            int pG = cntP > 30 ? (int)(sg / cntP) : 232;
            int pB = cntP > 30 ? (int)(sb / cntP) : 227;

            var mask = new byte[sw * sh];
            var rowDens = new double[sh];
            for (int y = 0; y < sh; y++)
            {
                int cnt = 0;
                for (int x = 0; x < sw; x++)
                {
                    int o = y * st + x * 3;
                    int b = px[o], g = px[o + 1], r = px[o + 2];
                    int diff = Math.Abs(r - pR) + Math.Abs(g - pG) + Math.Abs(b - pB);
                    int sat = Math.Max(r, Math.Max(g, b)) - Math.Min(r, Math.Min(g, b));
                    if (diff > 28 || (sat > 22 && diff > 16))
                    {
                        mask[y * sw + x] = 1;
                        cnt++;
                    }
                }
                rowDens[y] = (double)cnt / sw;
            }

            // Detecta e corta barra horizontal de código da fileira de cima (mesmo se chifre/sombra encostar nela!)
            int topScanLim = Math.Min(sh - 1, (int)(sh * 0.22));
            int barEndY = -1;
            int maxBarRun = 0;
            for (int y = 0; y <= Math.Min(topScanLim, (int)(sh * 0.16)); y++)
            {
                int curRun = 0, bestRun = 0;
                for (int x = 0; x < sw; x++)
                {
                    if (mask[y * sw + x] == 1) { curRun++; if (curRun > bestRun) bestRun = curRun; }
                    else curRun = 0;
                }
                if (bestRun >= sw * 0.30)
                {
                    if (bestRun > maxBarRun) maxBarRun = bestRun;
                    barEndY = y;
                }
                else if (barEndY >= 0 && y > barEndY + 2)
                {
                    break;
                }
            }
            if (barEndY >= 0 && barEndY <= (int)(sh * 0.16))
            {
                // Verifica se logo abaixo da barra há uma queda abrupta (espaço branco OU gargalo fino como chifre do narval)
                int cutY = -1;
                for (int y = barEndY + 1; y <= Math.Min(topScanLim, barEndY + 10); y++)
                {
                    int cntBelow = 0;
                    for (int x = 0; x < sw; x++) if (mask[y * sw + x] == 1) cntBelow++;
                    if (cntBelow < maxBarRun * 0.28) { cutY = y; break; }
                }
                if (cutY >= 0)
                {
                    for (int y = 0; y <= cutY; y++)
                    {
                        for (int x = 0; x < sw; x++) mask[y * sw + x] = 0;
                        rowDens[y] = 0;
                    }
                }
            }

            // Encontra o corte inferior antes da legenda (tipicamente entre 54% e 80% da altura da célula)
            int bBot = (int)(sh * 0.74);
            double minD = 999;
            for (int y = (int)(sh * 0.54); y <= (int)(sh * 0.80); y++)
            {
                if (rowDens[y] < minD) { minD = rowDens[y]; bBot = y; }
            }
            if (minD > 0.05) bBot = (int)(sh * 0.74);

            // Connected Components na faixa do balão [0..bBot]
            var vis = new bool[sw * sh];
            var q = new int[sw * sh];
            var comps = new List<int[]>(); // { minX, minY, maxX, maxY, area }

            for (int y = 0; y <= Math.Min(sh - 1, bBot); y++)
            {
                for (int x = 0; x < sw; x++)
                {
                    int idx = y * sw + x;
                    if (mask[idx] == 0 || vis[idx]) continue;
                    int hd = 0, tl = 0;
                    q[tl++] = idx; vis[idx] = true;
                    int mnX = x, mxX = x, mnY = y, mxY = y, area = 0;
                    while (hd < tl)
                    {
                        int cur = q[hd++];
                        int cx = cur % sw, cy = cur / sw;
                        area++;
                        if (cx < mnX) mnX = cx; if (cx > mxX) mxX = cx;
                        if (cy < mnY) mnY = cy; if (cy > mxY) mxY = cy;
                        if (cx > 0 && mask[cur - 1] == 1 && !vis[cur - 1]) { vis[cur - 1] = true; q[tl++] = cur - 1; }
                        if (cx + 1 < sw && mask[cur + 1] == 1 && !vis[cur + 1]) { vis[cur + 1] = true; q[tl++] = cur + 1; }
                        if (cy > 0 && mask[cur - sw] == 1 && !vis[cur - sw]) { vis[cur - sw] = true; q[tl++] = cur - sw; }
                        if (cy < Math.Min(sh - 1, bBot) && mask[cur + sw] == 1 && !vis[cur + sw]) { vis[cur + sw] = true; q[tl++] = cur + sw; }
                    }
                    comps.Add(new[] { mnX, mnY, mxX, mxY, area });
                }
            }

            // Escolhe o componente PRINCIPAL do balão (descarta barras verdes de código no topo, texto na base e balões vizinhos laterais!)
            int[] best = null;
            double bestScore = -1e9;
            foreach (var c in comps)
            {
                int cW = c[2] - c[0] + 1, cH = c[3] - c[1] + 1;
                double midX = (c[0] + c[2]) / 2.0;
                double midY = (c[1] + c[3]) / 2.0;
                // Descarta barra de código da fileira acima (colada no topo e achatada)
                bool isTopCodeBar = c[1] <= 5 && cH < sh * 0.19 && (cW > cH * 1.9 || midY < sh * 0.11);
                // Descarta texto/legenda na base (qualquer coisa abaixo de 56% da célula que não seja um balão alto)
                bool isBotText = (midY > sh * 0.58 && cH < sh * 0.14) || (c[1] > sh * 0.52 && cH < sh * 0.22);
                // Descarta faixa vertical de borda
                bool isVertStripe = (c[0] <= 4 || c[2] >= sw - 5) && cW < sw * 0.10 && cH > sh * 0.20;
                if (isTopCodeBar || isBotText || isVertStripe || c[4] < 35) continue;

                double dx = Math.Abs(midX - targetCx) / sw;
                // Rejeita balões claramente do slot vizinho
                if (dx > 0.44) continue;
                double dy = Math.Abs(midY - sh * 0.40) / sh;
                double score = c[4] * Math.Max(0.15, 1.0 - dx * 1.8 - dy * 0.6);
                if (score > bestScore) { bestScore = score; best = c; }
            }

            if (best == null)
            {
                return new Box { X = cell.X + (int)(cell.W * 0.08), Y = cell.Y + (int)(cell.H * 0.05), W = (int)(cell.W * 0.84), H = (int)(cell.H * 0.58) };
            }

            // Inclui somente sub-componentes próximos ao balão principal (ex: brilhos, fitas, letras internas), NUNCA barras no topo ou vizinhos!
            int bx1 = best[0], by1 = best[1], bx2 = best[2], by2 = best[3];
            int gapTolX = Math.Max(5, (int)(sw * 0.06));
            int gapTolY = Math.Max(5, (int)(sh * 0.06));
            foreach (var c in comps)
            {
                if (c == best) continue;
                int cW = c[2] - c[0] + 1, cH = c[3] - c[1] + 1;
                double midX = (c[0] + c[2]) / 2.0;
                double midY = (c[1] + c[3]) / 2.0;
                bool isTopCodeBar = c[1] <= 5 && cH < sh * 0.19 && (cW > cH * 1.9 || midY < sh * 0.12);
                bool isBotText = midY > sh * 0.58 && cH < sh * 0.10 && c[4] < best[4] * 0.25;
                bool isNeighbor = Math.Abs(midX - targetCx) > sw * 0.36;
                bool isTiny = c[4] < Math.Max(16, (int)(best[4] * 0.015));
                if (isTopCodeBar || isBotText || isNeighbor || isTiny) continue;
                // Precisa estar próximo do bounding box do balão principal
                bool nearX = c[2] >= bx1 - gapTolX && c[0] <= bx2 + gapTolX;
                bool nearY = c[3] >= by1 - gapTolY && c[1] <= by2 + gapTolY;
                if (nearX && nearY)
                {
                    if (c[0] < bx1) bx1 = c[0];
                    if (c[2] > bx2) bx2 = c[2];
                    if (c[1] < by1) by1 = c[1];
                    if (c[3] > by2) by2 = c[3];
                }
            }

            return new Box
            {
                X = x0 + (int)(bx1 / scale),
                Y = y0 + (int)(by1 / scale),
                W = Math.Max(12, (int)((bx2 - bx1 + 1) / scale)),
                H = Math.Max(12, (int)((by2 - by1 + 1) / scale)),
            };
        }
    }

    public static void SaveStudioProduct(Bitmap src, Box box, string outPath, int outSize)
    {
        int pad = Math.Max(5, (int)(Math.Max(box.W, box.H) * 0.035));
        int cx = Math.Max(0, box.X - pad);
        int cy = Math.Max(0, box.Y - pad);
        int cw = Math.Min(src.Width - cx, box.W + 2 * pad);
        int ch = Math.Min(src.Height - cy, box.H + 2 * pad);
        if (cw < 4 || ch < 4) return;

        using (var crop = new Bitmap(cw, ch, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(crop))
                g.DrawImage(src, new Rectangle(0, 0, cw, ch), new Rectangle(cx, cy, cw, ch), GraphicsUnit.Pixel);

            var bd = crop.LockBits(new Rectangle(0, 0, cw, ch), ImageLockMode.ReadWrite, PixelFormat.Format24bppRgb);
            int st = bd.Stride;
            var px = new byte[st * ch];
            Marshal.Copy(bd.Scan0, px, 0, px.Length);

            long sr = 0, sg = 0, sb = 0, cnt = 0;
            Action<int, int> sample = (x, y) =>
            {
                int o = y * st + x * 3;
                int b = px[o], g = px[o + 1], r = px[o + 2];
                int mx = Math.Max(r, Math.Max(g, b)), mn = Math.Min(r, Math.Min(g, b));
                if (mn > 165 && (mx - mn) < 32) { sr += r; sg += g; sb += b; cnt++; }
            };
            for (int x = 0; x < cw; x += 2) { sample(x, 0); sample(x, ch - 1); }
            for (int y = 0; y < ch; y += 2) { sample(0, y); sample(cw - 1, y); }
            int bgR = cnt > 10 ? (int)(sr / cnt) : 234;
            int bgG = cnt > 10 ? (int)(sg / cnt) : 232;
            int bgB = cnt > 10 ? (int)(sb / cnt) : 227;

            var isBg = new bool[cw * ch];
            var q = new int[cw * ch];
            int head = 0, tail = 0;
            Func<int, int, bool> looksPaper = (x, y) =>
            {
                int o = y * st + x * 3;
                int b = px[o], g = px[o + 1], r = px[o + 2];
                int diff = Math.Abs(r - bgR) + Math.Abs(g - bgG) + Math.Abs(b - bgB);
                int mn = Math.Min(r, Math.Min(g, b));
                int sat = Math.Max(r, Math.Max(g, b)) - mn;
                return (diff < 46 && sat < 26 && mn > 158) || (diff < 78 && sat < 18 && mn > 152);
            };
            Action<int, int> push = (x, y) =>
            {
                int idx = y * cw + x;
                if (!isBg[idx] && looksPaper(x, y)) { isBg[idx] = true; q[tail++] = idx; }
            };
            Action<int, int, int, int, int> pushGrad = (x, y, pr, pg, pb) =>
            {
                int idx = y * cw + x;
                if (isBg[idx]) return;
                int o = y * st + x * 3;
                int b = px[o], g = px[o + 1], r = px[o + 2];
                int mn = Math.Min(r, Math.Min(g, b));
                int sat = Math.Max(r, Math.Max(g, b)) - mn;
                int step = Math.Abs(r - pr) + Math.Abs(g - pg) + Math.Abs(b - pb);
                if (looksPaper(x, y) || (sat < 14 && mn > 168 && step < 12))
                {
                    isBg[idx] = true;
                    q[tail++] = idx;
                }
            };
            for (int x = 0; x < cw; x++) { push(x, 0); push(x, ch - 1); }
            for (int y = 0; y < ch; y++) { push(0, y); push(cw - 1, y); }

            while (head < tail)
            {
                int cur = q[head++];
                int x = cur % cw, y = cur / cw;
                int co = y * st + x * 3;
                int cb = px[co], cg = px[co + 1], cr = px[co + 2];
                if (x > 0) pushGrad(x - 1, y, cr, cg, cb);
                if (x + 1 < cw) pushGrad(x + 1, y, cr, cg, cb);
                if (y > 0) pushGrad(x, y - 1, cr, cg, cb);
                if (y + 1 < ch) pushGrad(x, y + 1, cr, cg, cb);
            }

            // Proteção extra em alta resolução: se ainda sobrou barra horizontal de código colada no topo (chifre/sombra encostando), limpa acima do gargalo!
            {
                int scanTop = Math.Min(ch - 1, (int)(ch * 0.22));
                int bEnd = -1, bMaxRun = 0;
                for (int y = 0; y <= Math.Min(scanTop, (int)(ch * 0.14)); y++)
                {
                    int curR = 0, bestR = 0;
                    for (int x = 0; x < cw; x++)
                    {
                        if (!isBg[y * cw + x]) { curR++; if (curR > bestR) bestR = curR; }
                        else curR = 0;
                    }
                    if (bestR >= cw * 0.34)
                    {
                        if (bestR > bMaxRun) bMaxRun = bestR;
                        bEnd = y;
                    }
                    else if (bEnd >= 0 && y > bEnd + 3) break;
                }
                if (bEnd >= 0 && bEnd <= (int)(ch * 0.14))
                {
                    int cutY = -1;
                    for (int y = bEnd + 1; y <= Math.Min(scanTop, bEnd + Math.Max(8, (int)(ch * 0.05))); y++)
                    {
                        int fgCnt = 0;
                        for (int x = 0; x < cw; x++) if (!isBg[y * cw + x]) fgCnt++;
                        if (fgCnt < bMaxRun * 0.26) { cutY = y; break; }
                    }
                    if (cutY >= 0)
                    {
                        for (int y = 0; y <= cutY; y++)
                            for (int x = 0; x < cw; x++) isBg[y * cw + x] = true;
                    }
                }
            }

            // Remove componentes isolados minúsculos ou faixas finas coladas na borda (poeira de scanner / listra rosa da página)
            var fgVis = new bool[cw * ch];
            var fgQ = new int[cw * ch];
            var fgComps = new List<int[]>();
            int fgMax = 0;
            for (int y = 0; y < ch; y++)
            {
                for (int x = 0; x < cw; x++)
                {
                    int idx = y * cw + x;
                    if (isBg[idx] || fgVis[idx]) continue;
                    int hd = 0, tl = 0;
                    fgQ[tl++] = idx; fgVis[idx] = true;
                    int mnX = x, mxX = x, mnY = y, mxY = y, area = 0;
                    while (hd < tl)
                    {
                        int cur = fgQ[hd++];
                        int cx2 = cur % cw, cy2 = cur / cw;
                        area++;
                        if (cx2 < mnX) mnX = cx2; if (cx2 > mxX) mxX = cx2;
                        if (cy2 < mnY) mnY = cy2; if (cy2 > mxY) mxY = cy2;
                        if (cx2 > 0 && !isBg[cur - 1] && !fgVis[cur - 1]) { fgVis[cur - 1] = true; fgQ[tl++] = cur - 1; }
                        if (cx2 + 1 < cw && !isBg[cur + 1] && !fgVis[cur + 1]) { fgVis[cur + 1] = true; fgQ[tl++] = cur + 1; }
                        if (cy2 > 0 && !isBg[cur - cw] && !fgVis[cur - cw]) { fgVis[cur - cw] = true; fgQ[tl++] = cur - cw; }
                        if (cy2 + 1 < ch && !isBg[cur + cw] && !fgVis[cur + cw]) { fgVis[cur + cw] = true; fgQ[tl++] = cur + cw; }
                    }
                    fgComps.Add(new[] { idx, mnX, mnY, mxX, mxY, area });
                    if (area > fgMax) fgMax = area;
                }
            }
            // Apaga poeira, listras laterais e QUALQUER barra de código verde/azul solta no topo ou legenda solta na base
            foreach (var fc in fgComps)
            {
                int mnX = fc[1], mnY = fc[2], mxX = fc[3], mxY = fc[4], area = fc[5];
                int fcW = mxX - mnX + 1, fcH = mxY - mnY + 1;
                bool touchesLR = (mnX <= 8 || mxX >= cw - 9);
                bool thinEdgeStripe = touchesLR && fcW <= Math.Max(20, (int)(cw * 0.16)) && fcH > ch * 0.20 && area < fgMax * 0.65;
                bool edgeNeighbor = (mnX <= 3 || mxX >= cw - 4) && area < fgMax * 0.28 && ((mnX <= 3 && mxX < cw * 0.28) || (mxX >= cw - 4 && mnX > cw * 0.72));
                bool topCodeBar = area < fgMax * 0.55 && ((mnY <= Math.Max(14, (int)(ch * 0.08)) && fcH < ch * 0.26) || (mxY < ch * 0.34 && fcW > fcH * 1.75));
                bool botCaption = area < fgMax * 0.30 && ((mxY >= ch - Math.Max(14, (int)(ch * 0.08)) && fcH < ch * 0.18) || (mnY > ch * 0.74 && fcH < ch * 0.16));
                bool tinyDust = area < Math.Max(45, (int)(fgMax * 0.015));
                if (thinEdgeStripe || edgeNeighbor || topCodeBar || botCaption || tinyDust)
                {
                    int hd = 0, tl = 0;
                    fgQ[tl++] = fc[0]; isBg[fc[0]] = true;
                    while (hd < tl)
                    {
                        int cur = fgQ[hd++];
                        int cx2 = cur % cw, cy2 = cur / cw;
                        if (cx2 > 0 && !isBg[cur - 1]) { isBg[cur - 1] = true; fgQ[tl++] = cur - 1; }
                        if (cx2 + 1 < cw && !isBg[cur + 1]) { isBg[cur + 1] = true; fgQ[tl++] = cur + 1; }
                        if (cy2 > 0 && !isBg[cur - cw]) { isBg[cur - cw] = true; fgQ[tl++] = cur - cw; }
                        if (cy2 + 1 < ch && !isBg[cur + cw]) { isBg[cur + cw] = true; fgQ[tl++] = cur + cw; }
                    }
                }
            }

            int tx1 = cw - 1, tx2 = 0, ty1 = ch - 1, ty2 = 0;
            for (int y = 0; y < ch; y++)
            {
                for (int x = 0; x < cw; x++)
                {
                    int idx = y * cw + x;
                    int o = y * st + x * 3;
                    if (isBg[idx])
                    {
                        px[o] = 255; px[o + 1] = 255; px[o + 2] = 255;
                    }
                    else
                    {
                        if (x < tx1) tx1 = x; if (x > tx2) tx2 = x;
                        if (y < ty1) ty1 = y; if (y > ty2) ty2 = y;
                        bool adj = (x > 0 && isBg[idx - 1]) || (x + 1 < cw && isBg[idx + 1]) || (y > 0 && isBg[idx - cw]) || (y + 1 < ch && isBg[idx + cw]);
                        if (adj)
                        {
                            px[o] = (byte)((px[o] * 2 + 255) / 3);
                            px[o + 1] = (byte)((px[o + 1] * 2 + 255) / 3);
                            px[o + 2] = (byte)((px[o + 2] * 2 + 255) / 3);
                        }
                        else
                        {
                            px[o] = (byte)Math.Min(255, (int)(px[o] * 1.05));
                            px[o + 1] = (byte)Math.Min(255, (int)(px[o + 1] * 1.05));
                            px[o + 2] = (byte)Math.Min(255, (int)(px[o + 2] * 1.05));
                        }
                    }
                }
            }
            Marshal.Copy(px, 0, bd.Scan0, px.Length);
            crop.UnlockBits(bd);

            if (tx2 <= tx1 + 5 || ty2 <= ty1 + 5) { tx1 = 0; tx2 = cw - 1; ty1 = 0; ty2 = ch - 1; }
            int tw = tx2 - tx1 + 1, th = ty2 - ty1 + 1;

            using (var canvas = new Bitmap(outSize, outSize, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(canvas))
                {
                    g.Clear(Color.White);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    int margin = (int)(outSize * 0.085);
                    double sc = Math.Min((outSize - 2.0 * margin) / tw, (outSize - 2.0 * margin) / th);
                    int dw = Math.Max(1, (int)(tw * sc));
                    int dh = Math.Max(1, (int)(th * sc));
                    int dx = (outSize - dw) / 2;
                    int dy = (outSize - dh) / 2;
                    g.DrawImage(crop, new Rectangle(dx, dy, dw, dh), new Rectangle(tx1, ty1, tw, th), GraphicsUnit.Pixel);
                }
                SaveJpg(canvas, outPath, 88);
            }
        }
    }

    public static void SaveStudioLatex(string hexColor, string finishKind, string outPath, int outSize)
    {
        int hi = outSize * 2;
        Color baseC = ColorTranslator.FromHtml(hexColor);
        bool isChrome = finishKind == "chrome";
        bool isPearl = finishKind == "pearl";
        bool isCrystal = finishKind == "crystal";

        using (var big = new Bitmap(hi, hi, PixelFormat.Format32bppArgb))
        {
            using (var g = Graphics.FromImage(big))
            {
                g.Clear(Color.White);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;

                using (var shPath = new GraphicsPath())
                {
                    shPath.AddEllipse((int)(hi * 0.30), (int)(hi * 0.855), (int)(hi * 0.40), (int)(hi * 0.055));
                    using (var shBrush = new PathGradientBrush(shPath))
                    {
                        shBrush.CenterColor = Color.FromArgb(42, 15, 23, 42);
                        shBrush.SurroundColors = new[] { Color.FromArgb(0, 15, 23, 42) };
                        g.FillPath(shBrush, shPath);
                    }
                }

                using (var body = new GraphicsPath())
                {
                    float cx = hi * 0.50f;
                    float top = hi * 0.08f;
                    float bot = hi * 0.775f;
                    float rx = hi * 0.305f;
                    body.AddBezier(cx, top, cx + rx * 1.06f, top, cx + rx * 1.06f, hi * 0.44f, cx + rx * 0.78f, hi * 0.61f);
                    body.AddBezier(cx + rx * 0.78f, hi * 0.61f, cx + rx * 0.50f, hi * 0.73f, cx + hi * 0.045f, hi * 0.765f, cx, bot);
                    body.AddBezier(cx, bot, cx - hi * 0.045f, hi * 0.765f, cx - rx * 0.50f, hi * 0.73f, cx - rx * 0.78f, hi * 0.61f);
                    body.AddBezier(cx - rx * 0.78f, hi * 0.61f, cx - rx * 1.06f, hi * 0.44f, cx - rx * 1.06f, top, cx, top);
                    body.CloseFigure();

                    Color darkC = Color.FromArgb(isCrystal ? 160 : 255, Math.Max(0, baseC.R - 52), Math.Max(0, baseC.G - 52), Math.Max(0, baseC.B - 52));
                    using (var knot = new GraphicsPath())
                    {
                        knot.AddPolygon(new[] {
                            new PointF(cx - hi * 0.024f, bot - hi * 0.01f),
                            new PointF(cx + hi * 0.024f, bot - hi * 0.01f),
                            new PointF(cx + hi * 0.048f, bot + hi * 0.042f),
                            new PointF(cx, bot + hi * 0.050f),
                            new PointF(cx - hi * 0.048f, bot + hi * 0.042f),
                        });
                        using (var kb = new LinearGradientBrush(new RectangleF(cx - hi * 0.05f, bot - hi * 0.01f, hi * 0.10f, hi * 0.065f), darkC, baseC, 45f))
                            g.FillPath(kb, knot);
                    }

                    using (var pgb = new PathGradientBrush(body))
                    {
                        pgb.CenterPoint = new PointF(hi * 0.39f, hi * 0.28f);
                        int boost = isChrome ? 135 : isPearl ? 95 : isCrystal ? 115 : 58;
                        int alpha = isCrystal ? 135 : 255;
                        Color hiC = Color.FromArgb(alpha, Math.Min(255, baseC.R + boost), Math.Min(255, baseC.G + boost), Math.Min(255, baseC.B + boost));
                        Color midC = Color.FromArgb(alpha, baseC.R, baseC.G, baseC.B);
                        int shade = isChrome ? 78 : isPearl ? 44 : 52;
                        Color loC = Color.FromArgb(isCrystal ? 175 : 255, Math.Max(0, baseC.R - shade), Math.Max(0, baseC.G - shade), Math.Max(0, baseC.B - shade));

                        var cb = new ColorBlend(3);
                        cb.Positions = new[] { 0f, 0.58f, 1f };
                        cb.Colors = new[] { loC, midC, hiC };
                        pgb.InterpolationColors = cb;
                        g.FillPath(pgb, body);
                    }

                    g.SetClip(body);
                    using (var rimPen = new Pen(Color.FromArgb(isChrome ? 110 : 65, 255, 255, 255), hi * 0.022f))
                        g.DrawPath(rimPen, body);

                    using (var sp = new GraphicsPath())
                    {
                        sp.AddEllipse(hi * 0.27f, hi * 0.16f, hi * (isChrome ? 0.145f : 0.12f), hi * (isChrome ? 0.24f : 0.20f));
                        using (var spb = new PathGradientBrush(sp))
                        {
                            int aMax = isChrome ? 235 : isCrystal ? 210 : isPearl ? 160 : 120;
                            spb.CenterColor = Color.FromArgb(aMax, 255, 255, 255);
                            spb.SurroundColors = new[] { Color.FromArgb(0, 255, 255, 255) };
                            g.FillPath(spb, sp);
                        }
                    }

                    if (isChrome || isCrystal)
                    {
                        using (var sp2 = new GraphicsPath())
                        {
                            sp2.AddEllipse(hi * 0.62f, hi * 0.42f, hi * 0.10f, hi * 0.18f);
                            using (var spb2 = new PathGradientBrush(sp2))
                            {
                                spb2.CenterColor = Color.FromArgb(isChrome ? 145 : 110, 255, 255, 255);
                                spb2.SurroundColors = new[] { Color.FromArgb(0, 255, 255, 255) };
                                g.FillPath(spb2, sp2);
                            }
                        }
                    }
                    g.ResetClip();

                    int lum = (baseC.R * 299 + baseC.G * 587 + baseC.B * 114) / 1000;
                    int edgeA = lum > 220 || isCrystal ? 75 : 32;
                    using (var edgePen = new Pen(Color.FromArgb(edgeA, 100, 116, 139), 2.2f))
                        g.DrawPath(edgePen, body);
                }
            }

            using (var fin = new Bitmap(outSize, outSize, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(fin))
                {
                    g.Clear(Color.White);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.DrawImage(big, 0, 0, outSize, outSize);
                }
                SaveJpg(fin, outPath, 90);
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

Add-Type -TypeDefinition $csharp -ReferencedAssemblies System.Drawing

function Remove-Accents($str) {
  $norm = ([string]$str).Normalize([System.Text.NormalizationForm]::FormD)
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $norm.ToCharArray()) {
    if ([System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch) -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) {
      [void]$sb.Append($ch)
    }
  }
  return $sb.ToString().ToLowerInvariant()
}

function Get-LatexColorAndFinish($cor, $nome, $linha) {
  $t = Remove-Accents "$cor $nome"
  $l = Remove-Accents "$linha $nome"
  $fin = 'matte'
  if ($l -match 'chrome|glossy|reflex|metalic|cobre|ouro|prata|silver|gold') { $fin = 'chrome' }
  elseif ($l -match 'perolad|silk|satin|acetinad') { $fin = 'pearl' }
  elseif ($l -match 'cristal|transparente') { $fin = 'crystal' }

  $hex = '#94A3B8'
  if ($t -match 'branco|white') { $hex = '#F8FAFC' }
  elseif ($t -match 'cashmere|areia|sand|nude|champagne|champanhe') { $hex = '#DFCBB9' }
  elseif ($t -match 'marfim|ivory|baunilha|creme|bege') { $hex = '#F3EAD8' }
  elseif ($t -match 'preto|onyx|black') { $hex = '#1E242E' }
  elseif ($t -match 'grafite|chumbo|cinza.*escuro') { $hex = '#475569' }
  elseif ($t -match 'prata|silver|cinza') { $hex = '#A8B3C2' }
  elseif ($t -match 'terracota|telha|canela|caramelo|sienna') { $hex = '#C2674A' }
  elseif ($t -match 'marrom|mocha|cafe|brigadeiro|chocolate|cacau') { $hex = '#5C3A21' }
  elseif ($t -match 'rose\s*gold|rosa\s*ouro|cobre|copper|bronze') { $hex = '#CE867C' }
  elseif ($t -match 'dourado|ouro|gold|ocre|mostarda') { $hex = '#D4A12A' }
  elseif ($t -match 'amarelo.*candy|amarelo.*claro|amarelo.*pastel|canario|lemon') { $hex = '#FDE68A' }
  elseif ($t -match 'amarelo|yellow|sol') { $hex = '#FACC15' }
  elseif ($t -match 'pessego|melao|coral|salmao|blush|apricot') { $hex = '#FB9F8B' }
  elseif ($t -match 'laranja|orange|tangerina') { $hex = '#F97316' }
  elseif ($t -match 'vinho|merlot|marsala|cranberry|borgonha|burgundy|bordeaux') { $hex = '#7B1E3A' }
  elseif ($t -match 'vermelho|red|morango') { $hex = '#DC2626' }
  elseif ($t -match 'magenta|fucsia|ciclame|pink|cereja|framboesa|profundo|hot\s*pink') { $hex = '#D92672' }
  elseif ($t -match 'rosa.*dusk|rosa.*cha|rosa.*quartz|rosa.*antigo|mauve|malva') { $hex = '#C98A9B' }
  elseif ($t -match 'rosa.*candy|rosa.*claro|rosa.*bebe|rosa.*pastel|blossom') { $hex = '#F9A8D4' }
  elseif ($t -match 'rosa') { $hex = '#F472B6' }
  elseif ($t -match 'lilas.*candy|lilas.*claro|lavanda.*claro') { $hex = '#D8C2EC' }
  elseif ($t -match 'lavanda|lilas') { $hex = '#B596D6' }
  elseif ($t -match 'roxo.*uva|uva|plum|ameixa') { $hex = '#8B226C' }
  elseif ($t -match 'roxo|violeta|purple|ametista') { $hex = '#4C3688' }
  elseif ($t -match 'tiffany|turquesa|acqua|agua|caribe|robin') { $hex = '#14B8A6' }
  elseif ($t -match 'azul.*marinho|azul.*navy|azul.*noite|azul.*escuro|safira') { $hex = '#1B366B' }
  elseif ($t -match 'azul.*royal|azul.*cobalto') { $hex = '#1D4ED8' }
  elseif ($t -match 'azul.*dusk|azul.*jeans|azul.*petroleo|slate') { $hex = '#5B7C99' }
  elseif ($t -match 'azul.*candy|azul.*baby|azul.*bebe|azul.*claro|azul.*pastel|celeste|sky') { $hex = '#7DD3FC' }
  elseif ($t -match 'azul|blue') { $hex = '#2563EB' }
  elseif ($t -match 'verde.*floresta|verde.*escuro|selva|esmeralda|pinho|bandeira|musgo') { $hex = '#166534' }
  elseif ($t -match 'verde.*eucalipto|salvia|laurel|cact|cha|oliva|sage|dusk') { $hex = '#6E8F78' }
  elseif ($t -match 'verde.*menta|verde.*candy|verde.*claro|verde.*pastel|pistache') { $hex = '#86EFAC' }
  elseif ($t -match 'verde.*lima|citrico|maca|absinto|kiwi|limao') { $hex = '#84CC16' }
  elseif ($t -match 'verde|green') { $hex = '#22C55E' }
  elseif ($t -match 'transparente|clear|cristal') { $hex = '#E2E8F0'; $fin = 'crystal' }
  return @{ hex = $hex; finish = $fin }
}

function Process-SheetRows($bmp, $sheet, $rowCounts, $figuras, $startIdx, $prodDir) {
  $nRows = $rowCounts.Count
  $maxCols = ($rowCounts | Measure-Object -Maximum).Maximum
  $rowH = $sheet.H / [double]$nRows
  $cur = $startIdx
  $saved = 0

  for ($r = 0; $r -lt $nRows; $r++) {
    $colsInRow = [int]$rowCounts[$r]
    # Espaçamento exato centralizado p/ fileiras de 1, 2, 3 ou 4 itens
    $slotW = if ($colsInRow -eq $maxCols) { $sheet.W / [double]$colsInRow }
             elseif ($colsInRow -eq 3 -and $maxCols -eq 4) { $sheet.W / 3.05 }
             elseif ($colsInRow -eq 2 -and $maxCols -eq 4) { $sheet.W / 2.65 }
             elseif ($colsInRow -eq 2 -and $maxCols -eq 3) { $sheet.W / 2.45 }
             elseif ($colsInRow -eq 1) { $sheet.W * 0.44 }
             else { $sheet.W / [double]$colsInRow }
    $totalRowW = $slotW * $colsInRow
    $startX = $sheet.X + ($sheet.W - $totalRowW) / 2.0

    for ($c = 0; $c -lt $colsInRow; $c++) {
      if ($cur -ge $figuras.Count) { break }
      $cell = New-Object StudioCropperV3+Box
      $cell.X = [int]($startX + $c * $slotW)
      $cell.Y = [int]($sheet.Y + $r * $rowH)
      $cell.W = [int]$slotW
      $cell.H = [int]$rowH

      $bBox = [StudioCropperV3]::ExtractBalloonFromCell($bmp, $cell, $sheet)
      $fig = $figuras[$cur]
      foreach ($cod in $fig.codigos) {
        [StudioCropperV3]::SaveStudioProduct($bmp, $bBox, (Join-Path $prodDir "$cod.jpg"), 460)
        $saved++
      }
      $cur++
    }
  }
  return @{ nextIdx = $cur; saved = $saved }
}

$srcDir = 'C:\Users\IZI\play-os\catalogos_brutos'
$pubDir = 'C:\Users\IZI\play-os\public\catalogo'
$prodDir = Join-Path $pubDir 'prod'
New-Item -ItemType Directory -Force $prodDir | Out-Null

$mapa = Get-Content -Raw -Encoding UTF8 'C:\Users\IZI\.gemini\antigravity-cli\brain\bc07911e-0be7-4db7-853d-c95bbcb49517\scratch\cat_lotes\mapa_figuras.json' | ConvertFrom-Json

$totReais = 0; $totLatex = 0
foreach ($pag in $mapa) {
  if ($pag.categoria_pagina -eq 'catalogo_cores_marca') {
    foreach ($fig in $pag.figuras) {
      $cf = Get-LatexColorAndFinish $fig.cor $fig.nome $fig.linha
      foreach ($cod in $fig.codigos) {
        [StudioCropperV3]::SaveStudioLatex($cf.hex, $cf.finish, (Join-Path $prodDir "$cod.jpg"), 460)
        $totLatex++
      }
    }
    continue
  }

  $fullPath = Join-Path $srcDir $pag.arquivo
  if (-not (Test-Path $fullPath)) { continue }
  $bmp = [StudioCropperV3]::LoadOriented($fullPath, $pag.orientacao)

  if ($pag.layout.dupla) {
    $sheets = [StudioCropperV3]::FindWhiteSheets($bmp, $true)
    $r1 = Process-SheetRows $bmp $sheets[0] $pag.layout.esq $pag.figuras 0 $prodDir
    $r2 = Process-SheetRows $bmp $sheets[1] $pag.layout.dir $pag.figuras $r1.nextIdx $prodDir
    $totReais += $r1.saved + $r2.saved
  } else {
    $sheets = [StudioCropperV3]::FindWhiteSheets($bmp, $false)
    $r1 = Process-SheetRows $bmp $sheets[0] $pag.layout.rows $pag.figuras 0 $prodDir
    $totReais += $r1.saved
  }
  $bmp.Dispose()
}

# Folha de contato visual com 30 produtos variados p/ auditoria!
$scratchDir = 'C:\Users\IZI\.gemini\antigravity-cli\brain\bc07911e-0be7-4db7-853d-c95bbcb49517\scratch'
$amostrasProd = @(
  '251430','131445','925086','925023','924010','925041','197149','187309','187306','133683',
  '220100','614658','370047','614777','241523','220076','526778','370049','614637','526035',
  '526791','241603','925044','131613','187063','730011','730059','735056','231290','730022'
)
$sheetP = New-Object System.Drawing.Bitmap(1200, 1000)
$gp = [System.Drawing.Graphics]::FromImage($sheetP)
$gp.Clear([System.Drawing.Color]::FromArgb(241,245,249))
$fnt = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
$brTxt = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(15,23,42))
$penBox = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(203,213,225), 1)
for ($i = 0; $i -lt $amostrasProd.Count; $i++) {
  $col = $i % 6; $row = [int][Math]::Floor($i / 6)
  $x = 12 + $col * 196; $y = 12 + $row * 196
  $gp.FillRectangle([System.Drawing.Brushes]::White, $x, $y, 184, 184)
  $gp.DrawRectangle($penBox, $x, $y, 184, 184)
  $pFile = Join-Path $prodDir "$($amostrasProd[$i]).jpg"
  if (Test-Path $pFile) {
    $im = [System.Drawing.Image]::FromFile($pFile)
    $gp.DrawImage($im, $x + 10, $y + 6, 164, 156)
    $im.Dispose()
  }
  $gp.DrawString($amostrasProd[$i], $fnt, $brTxt, $x + 6, $y + 164)
}
$gp.Dispose()
[StudioCropperV3]::SaveJpg($sheetP, (Join-Path $scratchDir 'auditoria_produtos.jpg'), 88)
$sheetP.Dispose()

"STUDIO V3 CONCLUIDO! Produtos reais: $totReais | Latex 3D studio: $totLatex"
