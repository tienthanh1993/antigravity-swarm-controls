param([string]$OpeningLabel, [string]$WorkspaceName)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class SwarmPreviewWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$ui = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]::Descendants

function Get-InvokingWindow {
    $owners = @(Get-Process -Name 'Antigravity IDE' -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty Id)
    $windows = @($ui::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition) |
        Where-Object { $owners -contains $_.Current.ProcessId -and $_.Current.ClassName -eq 'Chrome_WidgetWin_1' })
    if ($windows.Count -eq 1) { return $windows[0] }
    if ($OpeningLabel) {
        $itemId = [System.Windows.Automation.PropertyCondition]::new($ui::AutomationIdProperty,
            'local-workspace.antigravity-swarm-controls.swarmBoard')
        $itemName = [System.Windows.Automation.PropertyCondition]::new($ui::NameProperty, $OpeningLabel)
        $item = [System.Windows.Automation.AndCondition]::new($itemId, $itemName)
        $marked = @($windows | Where-Object { $_.FindFirst($scope, $item) })
        if ($marked.Count -eq 1) { return $marked[0] }
        if ($marked.Count -gt 1) { return }
    }
    # The status bar can be hidden when the command runs from the palette.
    if ($WorkspaceName) {
        $named = @($windows | Where-Object { ($_.Current.Name -split ' - ') -contains $WorkspaceName })
        if ($named.Count -eq 1) { return $named[0] }
        if ($named.Count) { $windows = $named }
    }
    $foreground = [SwarmPreviewWindow]::GetForegroundWindow().ToInt64()
    $windows | Where-Object { $_.Current.NativeWindowHandle -eq $foreground } | Select-Object -First 1
}

$root = Get-InvokingWindow
if (!$root) { exit 2 }
$document = [System.Windows.Automation.PropertyCondition]::new(
    $ui::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
$agentName = [System.Windows.Automation.PropertyCondition]::new($ui::NameProperty, 'Agent')
$agentDoc = [System.Windows.Automation.AndCondition]::new($document, $agentName)
$agents = @($root.FindAll($scope, $agentDoc) | Where-Object { !$_.Current.IsOffscreen })
if ($agents.Count -ne 1) { exit 3 }

# The Agent header identifies the current chat even when Jetski has focus.
# Its title is also checked against this workspace's saved conversation ID.
$buttons = [System.Windows.Automation.PropertyCondition]::new(
    $ui::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
$titles = @($agents[0].FindAll($scope, $buttons) | ForEach-Object {
    $button = $_.Current
    if (!$button.IsOffscreen -and $button.Name.StartsWith('Conversation: ', [StringComparison]::Ordinal)) {
        $button.Name.Substring('Conversation: '.Length)
    }
} | Where-Object { $_ } | Select-Object -Unique)
if ($titles.Count -ne 1) { exit 3 }
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($titles[0].Normalize())
    [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
} finally { $sha.Dispose() }
