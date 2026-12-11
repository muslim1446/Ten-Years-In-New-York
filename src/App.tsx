/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export default function App() {
  const handleDownload = () => {
    const link = document.createElement('a');
    link.href = '/api/download';
    link.download = 'Ten-Years-in-New-York-Alex.pdf';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <main className="min-h-screen w-full bg-white flex items-center justify-center">
      <button
        type="button"
        onClick={handleDownload}
        className="px-3.5 py-1 text-sm font-sans text-black bg-[#efefef] border border-[#767676] rounded-[2px] hover:bg-[#e5e5e5] active:bg-[#d8d8d8] cursor-pointer"
      >
        Download
      </button>
    </main>
  );
}
