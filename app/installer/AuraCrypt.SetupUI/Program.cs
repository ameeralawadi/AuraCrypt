namespace AuraCrypt.Setup
{
    using WixToolset.BootstrapperApplicationApi;

    internal static class Program
    {
        private static int Main()
        {
            ManagedBootstrapperApplication.Run(new SetupApplication());
            return 0;
        }
    }
}
