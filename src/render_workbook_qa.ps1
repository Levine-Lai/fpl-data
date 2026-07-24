param(
    [Parameter(Mandatory = $true)]
    [string]$WorkbookPath,
    [Parameter(Mandatory = $true)]
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new()

$workbookFullPath = (Resolve-Path -LiteralPath $WorkbookPath).Path
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$outputFullPath = (Resolve-Path -LiteralPath $OutputDirectory).Path

$specs = @(
    @{ Sheet = 'Dashboard'; Range = 'A1:N31'; File = 'dashboard.pdf' },
    @{ Sheet = 'Predictions'; Range = 'A1:AE22'; File = 'predictions.pdf' },
    @{ Sheet = 'Feature Audit'; Range = 'A1:AL18'; File = 'feature_audit.pdf' },
    @{ Sheet = 'Backtest'; Range = 'A1:Q27'; File = 'backtest.pdf' },
    @{ Sheet = 'Roster Audit'; Range = 'A1:Q45'; File = 'roster_audit.pdf' },
    @{ Sheet = 'Price Changes'; Range = 'A1:U27'; File = 'price_changes.pdf' },
    @{ Sheet = 'Assumptions'; Range = 'A1:H29'; File = 'assumptions.pdf' },
    @{ Sheet = 'Method'; Range = 'A1:H40'; File = 'method.pdf' },
    @{ Sheet = 'Sources'; Range = 'A1:C16'; File = 'sources.pdf' }
)

$excel = $null
$workbook = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $workbook = $excel.Workbooks.Open($workbookFullPath, 0, $true)

    $priceSheet = $workbook.Worksheets.Item('Price Changes')
    $chartCount = $priceSheet.ChartObjects().Count
    if ($chartCount -lt 1) {
        throw 'Expected native price-change chart was not found.'
    }
    $priceChartPath = [IO.Path]::GetFullPath((Join-Path $outputFullPath '..\FPL_2026-27_price_changes.png'))
    $priceSheet.ChartObjects(1).Chart.Export($priceChartPath, 'PNG') | Out-Null

    foreach ($spec in $specs) {
        $sheet = $workbook.Worksheets.Item($spec.Sheet)
        $range = $sheet.Range($spec.Range)
        $sheet.PageSetup.PrintArea = $range.Address()
        $sheet.PageSetup.Orientation = 2
        $sheet.PageSetup.Zoom = $false
        $sheet.PageSetup.FitToPagesWide = 1
        $sheet.PageSetup.FitToPagesTall = 1
        $sheet.PageSetup.LeftMargin = $excel.InchesToPoints(0.2)
        $sheet.PageSetup.RightMargin = $excel.InchesToPoints(0.2)
        $sheet.PageSetup.TopMargin = $excel.InchesToPoints(0.2)
        $sheet.PageSetup.BottomMargin = $excel.InchesToPoints(0.2)
        $target = Join-Path $outputFullPath $spec.File
        $sheet.ExportAsFixedFormat(0, $target, 0, $true, $false) | Out-Null
        Write-Output ("rendered {0} {1}" -f $spec.Sheet, $target)
    }

    foreach ($sheetName in @('Dashboard', 'Backtest', 'Price Changes')) {
        $count = $workbook.Worksheets.Item($sheetName).ChartObjects().Count
        Write-Output ("native charts {0}: {1}" -f $sheetName, $count)
    }
}
finally {
    if ($null -ne $workbook) { $workbook.Close($false) }
    if ($null -ne $excel) { $excel.Quit() }
    if ($null -ne $workbook) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($workbook) }
    if ($null -ne $excel) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel) }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
