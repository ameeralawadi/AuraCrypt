#include "WinExplorer.h"
#include <windows.h>
#include <exdisp.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <comdef.h>

std::wstring getActiveExplorerPath() {
    HWND hwnd = GetForegroundWindow();
    if (!hwnd) return L"";

    wchar_t className[256];
    if (GetClassNameW(hwnd, className, 256) == 0) return L"";
    
    if (wcscmp(className, L"CabinetWClass") != 0 && wcscmp(className, L"ExploreWClass") != 0) {
        return L"";
    }

    IShellWindows* pShellWindows = nullptr;
    if (FAILED(CoCreateInstance(CLSID_ShellWindows, NULL, CLSCTX_ALL, IID_IShellWindows, (void**)&pShellWindows))) {
        return L"";
    }

    long count = 0;
    pShellWindows->get_Count(&count);

    std::wstring result = L"";

    for (long i = 0; i < count; ++i) {
        VARIANT index;
        VariantInit(&index);
        index.vt = VT_I4;
        index.lVal = i;

        IDispatch* pDisp = nullptr;
        if (SUCCEEDED(pShellWindows->Item(index, &pDisp)) && pDisp) {
            IWebBrowserApp* pBrowser = nullptr;
            if (SUCCEEDED(pDisp->QueryInterface(IID_IWebBrowserApp, (void**)&pBrowser)) && pBrowser) {
                HWND browserHwnd;
                if (SUCCEEDED(pBrowser->get_HWND((SHANDLE_PTR*)&browserHwnd)) && browserHwnd == hwnd) {
                    BSTR locationURL;
                    if (SUCCEEDED(pBrowser->get_LocationURL(&locationURL))) {
                        std::wstring url = locationURL;
                        SysFreeString(locationURL);

                        DWORD pcchPath = MAX_PATH;
                        wchar_t szPath[MAX_PATH];
                        if (SUCCEEDED(PathCreateFromUrlW(url.c_str(), szPath, &pcchPath, 0))) {
                            result = szPath;
                        }
                    }
                }
                pBrowser->Release();
            }
            pDisp->Release();
        }
        if (!result.empty()) break;
    }

    pShellWindows->Release();
    return result;
}
