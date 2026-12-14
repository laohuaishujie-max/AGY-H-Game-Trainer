using System;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;

class TestNumbers {
    static void Check(bool ok,[System.Runtime.CompilerServices.CallerLineNumber]int n=0) { if(!ok){Console.WriteLine("Failed assertion at "+n);throw new Exception("assertion failed");} }
    [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)] static void Set(IntPtr a,int n){Marshal.WriteInt32(a,n);}
    static void Main(string[] args) {
        if(args.Length!=0){
            var values=Marshal.AllocHGlobal(12);
            Set(values,547133);Set(IntPtr.Add(values,8),123);
            Marshal.WriteInt32(values,4,547133);
            Console.WriteLine("ready");
            while(true){
                var cmd=Console.ReadLine();
                if(cmd==null||cmd=="quit")return;
                if(cmd=="spend"){Set(values,456103);Set(IntPtr.Add(values,8),123);Console.WriteLine("spent");continue;}
                if(cmd=="buy"){Set(values,361067);Set(IntPtr.Add(values,8),123);Console.WriteLine("bought");continue;}
                if(cmd=="gain")Marshal.WriteInt32(values,0,578601);
                Console.WriteLine(Marshal.ReadInt32(values,0)+","+Marshal.ReadInt32(values,4));
            }
        }
        using(var game=Process.Start(new ProcessStartInfo(typeof(TestNumbers).Assembly.Location,"fixture"){
            UseShellExecute=false, RedirectStandardInput=true, RedirectStandardOutput=true,CreateNoWindow=true})){
            try{
                Check(game.StandardOutput.ReadLine()=="ready");
                var search=new GameNumbers(game);
                var token=CancellationToken.None;
                search.Search(547133,false,token);
                Console.WriteLine("initial matches: "+search.Count);
                Check(search.Count>=2&&!search.Ready);
                bool refused=false;
                try{search.Write(333);}catch{refused=true;}
                Check(refused);
                game.StandardInput.WriteLine("spend");
                Check(game.StandardOutput.ReadLine()=="spent");
                search.Search(456103,true,token);
                Console.WriteLine("refined: "+search.Count);
                game.StandardInput.WriteLine("buy"); Check(game.StandardOutput.ReadLine()=="bought");search.Search(361067,true,token); Console.WriteLine("refined again: "+search.Count);Check(search.Ready);
                search.Write(908729);Console.WriteLine("wrote");
                game.StandardInput.WriteLine("check");
                Check(game.StandardOutput.ReadLine()=="908729,547133");
                game.StandardInput.WriteLine("gain");
                Check(game.StandardOutput.ReadLine()=="578601,547133");
                refused=false;
                try{search.Write(123);}catch{refused=true;}
                Check(refused&&!search.Ready);
                game.StandardInput.WriteLine("check");
                Check(game.StandardOutput.ReadLine()=="578601,547133");
                search.Search(578601,false,token);
                Check(!search.Ready);
                search.Search(1887662,true,token);
                Check(search.Count==0&&!search.Ready);
                Console.WriteLine("PASS multiple matches, refine, single write, readback, stale value, reset, zero matches");
            }finally{game.StandardInput.Close();game.WaitForExit(3000);}
        }
    }
}
