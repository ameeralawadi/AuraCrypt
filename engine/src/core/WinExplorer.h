#pragma once
#include <string>
#include <vector>

std::wstring getActiveExplorerPath();
std::wstring selectTargetDialog(void* parentHwnd, const std::wstring& title);
