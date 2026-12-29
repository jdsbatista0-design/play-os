param(
    [Parameter(Mandatory=$true)][string]$InputImage,
    [Parameter(Mandatory=$true)][string]$OutputImage,
    [string]$LogoPath = "C:\Users\IZI\play-os\src\d6b0bbb8c3bf3018877f56d4aa5cfdbc05009cde-logo.png",
    [int]$Width = 1200,
    [int]$Height = 900,
    [string]$CotasJson = "[]",
    [string]$CotasFile = "",
    [int]$JpegQuality = 92
)

Add-Type -AssemblyName System.Drawing

$cs = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;

public class CotaItem
{
    public string tipo;      // "vertical" ou "horizontal"
    public string label;     // ex: "TOTAL", "UNICÓRNIO", "LARGURA"
    public string valor;     // ex: "2,30 m"
    public float x;          // 0..1 (vertical: pos linha; horizontal: inicio)
    public float x2;         // 0..1 (horizontal: fim; vertical: tick fim opcional)
    public float y;          // 0..1 (vertical: topo; horizontal: pos linha)
    public float y2;         // 0..1 (vertical: base)
    public float textOffset; // deslocamento opcional do texto em px
}

public class PlayCatalogCompositor
{
    public static void Compose(
        string inputPath,
        string outputPath,
        string logoPath,
        int outW,
        int outH,
        CotaItem[] cotas,
        long jpegQuality)
    {
        using (var src = Image.FromFile(inputPath))
        using (var bmp = new Bitmap(outW, outH, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bmp))
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;

            // 1) Enquadrar cover mantendo proporcao exata
            double srcAspect = (double)src.Width / src.Height;
            double dstAspect = (double)outW / outH;
            RectangleF srcRect;
            if (srcAspect > dstAspect)
            {
                float newW = (float)(src.Height * dstAspect);
                float offX = (src.Width - newW) / 2f;
                srcRect = new RectangleF(offX, 0, newW, src.Height);
            }
            else
            {
                float newH = (float)(src.Width / dstAspect);
                float offY = (src.Height - newH) / 2f;
                srcRect = new RectangleF(0, offY, src.Width, newH);
            }
            g.DrawImage(src, new RectangleF(0, 0, outW, outH), srcRect, GraphicsUnit.Pixel);

            // 2) Meia-lua / arco branco oficial no topo central + Logo oficial Play Balao
            float arcW = outW * 0.34f;
            float arcH = outH * 0.215f;
            float arcX = (outW - arcW) / 2f;
            float arcY = -arcH * 0.50f;

            // Sombra sutil do arco branco
            using (var shadowPath = new GraphicsPath())
            {
                shadowPath.AddEllipse(arcX, arcY + 3f, arcW, arcH);
                using (var shadowBrush = new SolidBrush(Color.FromArgb(35, 5, 12, 22)))
                {
                    g.FillPath(shadowBrush, shadowPath);
                }
            }
            // Arco branco puro
            using (var whiteBrush = new SolidBrush(Color.White))
            {
                g.FillEllipse(whiteBrush, arcX, arcY, arcW, arcH);
            }

            // Logo oficial centralizada dentro do arco
            if (!string.IsNullOrEmpty(logoPath) && System.IO.File.Exists(logoPath))
            {
                using (var logo = Image.FromFile(logoPath))
                {
                    float maxLogoH = outH * 0.088f;
                    float maxLogoW = arcW * 0.42f;
                    float sc = Math.Min(maxLogoW / logo.Width, maxLogoH / logo.Height);
                    float lw = logo.Width * sc;
                    float lh = logo.Height * sc;
                    float lx = (outW - lw) / 2f;
                    float ly = outH * 0.008f;
                    g.DrawImage(logo, lx, ly, lw, lh);
                }
            }

            // 3) Linhas de dimensionamento elegantes (somente cotas reais cadastradas)
            if (cotas != null && cotas.Length > 0)
            {
                Color lineCol = Color.FromArgb(235, 226, 206, 173);   // dourado champanhe elegante
                Color labelCol = Color.FromArgb(225, 228, 214, 189);
                Color valCol = Color.FromArgb(250, 248, 240, 224);

                using (var pen = new Pen(lineCol, 1.85f))
                using (var tickPen = new Pen(lineCol, 1.5f))
                using (var arrowBrush = new SolidBrush(lineCol))
                using (var labelFont = new Font("Segoe UI", Math.Max(11f, outH * 0.0145f), FontStyle.Regular, GraphicsUnit.Pixel))
                using (var valFont = new Font("Segoe UI Semibold", Math.Max(16f, outH * 0.0235f), FontStyle.Bold, GraphicsUnit.Pixel))
                using (var labelBrush = new SolidBrush(labelCol))
                using (var valBrush = new SolidBrush(valCol))
                using (var textShadow = new SolidBrush(Color.FromArgb(145, 8, 18, 30)))
                {
                    var sfCenter = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };

                    foreach (var c in cotas)
                    {
                        if (c == null || string.IsNullOrEmpty(c.valor)) continue;

                        if (string.Equals(c.tipo, "horizontal", StringComparison.OrdinalIgnoreCase))
                        {
                            float x1 = c.x * outW;
                            float x2 = c.x2 * outW;
                            float yy = c.y * outH;
                            float midX = (x1 + x2) / 2f;
                            float tickHalf = 10f;

                            // Ticks verticais nas pontas
                            g.DrawLine(tickPen, x1, yy - tickHalf, x1, yy + tickHalf);
                            g.DrawLine(tickPen, x2, yy - tickHalf, x2, yy + tickHalf);

                            // Medir texto para abrir respiro no meio da linha
                            string txt = string.IsNullOrEmpty(c.label) ? c.valor : (c.label + " " + c.valor);
                            var sz = g.MeasureString(txt, valFont);
                            float gapHalf = (sz.Width / 2f) + 12f;

                            if (x2 - x1 > gapHalf * 2 + 24)
                            {
                                g.DrawLine(pen, x1 + 6, yy, midX - gapHalf, yy);
                                g.DrawLine(pen, midX + gapHalf, yy, x2 - 6, yy);
                            }
                            else
                            {
                                g.DrawLine(pen, x1 + 6, yy, x2 - 6, yy);
                            }

                            // Pontas de seta esquerda/direita
                            DrawArrow(g, arrowBrush, x1 + 1, yy, -1, 0, 8f, 4f);
                            DrawArrow(g, arrowBrush, x2 - 1, yy, 1, 0, 8f, 4f);

                            float ty = yy + c.textOffset;
                            g.DrawString(txt, valFont, textShadow, midX + 1f, ty + 1f, sfCenter);
                            g.DrawString(txt, valFont, valBrush, midX, ty, sfCenter);
                        }
                        else
                        {
                            // Cota vertical
                            float xx = c.x * outW;
                            float y1 = c.y * outH;
                            float y2 = c.y2 * outH;
                            float midY = (y1 + y2) / 2f;
                            float tickL = 12f;
                            float tickR = (c.x2 > c.x) ? (c.x2 * outW - xx) : 14f;

                            // Ticks horizontais topo e base
                            g.DrawLine(tickPen, xx - tickL, y1, xx + tickR, y1);
                            g.DrawLine(tickPen, xx - tickL, y2, xx + tickR, y2);

                            // Espaço no meio para o texto
                            bool hasLabel = !string.IsNullOrEmpty(c.label);
                            float gapHalf = hasLabel ? 28f : 18f;

                            if (y2 - y1 > gapHalf * 2 + 32)
                            {
                                g.DrawLine(pen, xx, y1 + 6, xx, midY - gapHalf);
                                g.DrawLine(pen, xx, midY + gapHalf, xx, y2 - 6);
                            }
                            else
                            {
                                g.DrawLine(pen, xx, y1 + 6, xx, y2 - 6);
                            }

                            // Pontas de seta cima e baixo
                            DrawArrow(g, arrowBrush, xx, y1 + 1, 0, -1, 9f, 4.2f);
                            DrawArrow(g, arrowBrush, xx, y2 - 1, 0, 1, 9f, 4.2f);

                            float tx = xx + c.textOffset;
                            if (hasLabel)
                            {
                                string lbl = c.label.ToUpperInvariant();
                                g.DrawString(lbl, labelFont, textShadow, tx + 1f, midY - 10f + 1f, sfCenter);
                                g.DrawString(lbl, labelFont, labelBrush, tx, midY - 10f, sfCenter);
                                g.DrawString(c.valor, valFont, textShadow, tx + 1f, midY + 11f + 1f, sfCenter);
                                g.DrawString(c.valor, valFont, valBrush, tx, midY + 11f, sfCenter);
                            }
                            else
                            {
                                g.DrawString(c.valor, valFont, textShadow, tx + 1f, midY + 1f, sfCenter);
                                g.DrawString(c.valor, valFont, valBrush, tx, midY, sfCenter);
                            }
                        }
                    }
                }
            }

            // Salvar JPEG ou PNG
            string ext = System.IO.Path.GetExtension(outputPath).ToLowerInvariant();
            if (ext == ".png")
            {
                bmp.Save(outputPath, ImageFormat.Png);
            }
            else
            {
                ImageCodecInfo jpgEncoder = null;
                foreach (var c in ImageCodecInfo.GetImageEncoders())
                {
                    if (c.FormatID == ImageFormat.Jpeg.Guid) { jpgEncoder = c; break; }
                }
                var ep = new EncoderParameters(1);
                ep.Param[0] = new EncoderParameter(Encoder.Quality, jpegQuality);
                bmp.Save(outputPath, jpgEncoder, ep);
            }
        }
    }

    private static void DrawArrow(Graphics g, Brush b, float tipX, float tipY, float dx, float dy, float len, float halfW)
    {
        // dx, dy aponta na direcao da ponta
        float baseX = tipX - dx * len;
        float baseY = tipY - dy * len;
        float px = -dy * halfW;
        float py = dx * halfW;
        var pts = new PointF[]
        {
            new PointF(tipX, tipY),
            new PointF(baseX + px, baseY + py),
            new PointF(baseX - px, baseY - py)
        };
        g.FillPolygon(b, pts);
    }
}
"@

Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing

if ($CotasFile -and (Test-Path $CotasFile)) {
    $CotasJson = Get-Content -Path $CotasFile -Raw -Encoding UTF8
}
$rawCotas = $CotasJson | ConvertFrom-Json
$cotaList = New-Object System.Collections.Generic.List[CotaItem]
foreach ($item in $rawCotas) {
    $ci = New-Object CotaItem
    $ci.tipo = if ($item.tipo) { [string]$item.tipo } else { "vertical" }
    $ci.label = if ($item.label) { [string]$item.label } else { "" }
    $ci.valor = if ($item.valor) { [string]$item.valor } else { "" }
    $ci.x = [float]$item.x
    $ci.x2 = if ($null -ne $item.x2) { [float]$item.x2 } else { 0 }
    $ci.y = [float]$item.y
    $ci.y2 = if ($null -ne $item.y2) { [float]$item.y2 } else { 0 }
    $ci.textOffset = if ($null -ne $item.textOffset) { [float]$item.textOffset } else { 0 }
    $cotaList.Add($ci)
}

[PlayCatalogCompositor]::Compose($InputImage, $OutputImage, $LogoPath, $Width, $Height, $cotaList.ToArray(), [long]$JpegQuality)
Write-Output "OK: $OutputImage"
