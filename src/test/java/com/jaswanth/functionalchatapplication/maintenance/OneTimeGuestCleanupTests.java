package com.jaswanth.functionalchatapplication.maintenance;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import java.util.Set;
import static org.junit.jupiter.api.Assertions.*;

class OneTimeGuestCleanupTests {
    private static final String G="Guest_a1b2c3d4e5", G2="Guest_0123456789";
    JdbcTemplate plain; NamedParameterJdbcTemplate jdbc; TransactionTemplate tx;
    @BeforeEach void seed(){
        var ds=new DriverManagerDataSource("jdbc:h2:mem:cleanup"+System.nanoTime()+";DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE","sa","");
        plain=new JdbcTemplate(ds);jdbc=new NamedParameterJdbcTemplate(ds);tx=new TransactionTemplate(new DataSourceTransactionManager(ds));
        plain.execute("create table users(username varchar primary key, provider varchar not null)");
        plain.execute("create table refresh_token(username varchar)");
        plain.execute("create table chat_attachment(sender varchar,receiver varchar)");
        plain.execute("create table message(sender varchar,receiver varchar)");
        plain.execute("create table conversation(user1 varchar,user2 varchar)");
        for(String n:new String[]{G,G2,"Alice","Bobby"}){plain.update("insert into users values (?,?)",n,"LOCAL");plain.update("insert into refresh_token values (?)",n);}
        for(String t:new String[]{"chat_attachment","message","conversation"}){
            plain.update("insert into "+t+" values (?,?)",G,"Alice");
            plain.update("insert into "+t+" values (?,?)","Bobby",G2);
            plain.update("insert into "+t+" values (?,?)","Alice","Bobby");
        }
    }
    long count(String table){return plain.queryForObject("select count(*) from "+table,Long.class);}
    @Test void deletesOnlyGuestsAndGuestReferencesIdempotently(){
        var r=OneTimeGuestCleanup.clean(jdbc,tx,Set.of(G,G2),false);
        assertEquals(2,r.guestBefore());assertEquals(0,r.guestAfter());assertEquals(2,r.regularBefore());assertEquals(2,r.regularAfter());
        assertEquals(2,count("users"));assertEquals(2,count("refresh_token"));
        for(String t:new String[]{"chat_attachment","message","conversation"}) assertEquals(1,count(t));
        assertEquals(0,OneTimeGuestCleanup.clean(jdbc,tx,Set.of(G,G2),false).guestBefore());
    }
    @Test void unknownGuestStopsWithoutDeleting(){
        assertThrows(IllegalStateException.class,()->OneTimeGuestCleanup.clean(jdbc,tx,Set.of(G),false));
        assertEquals(4,count("users"));assertEquals(3,count("message"));
    }
    @Test void databaseConstraintRollsBackEveryDeletion(){
        plain.execute("create table unexpected_reference(username varchar references users(username))");
        plain.update("insert into unexpected_reference values (?)",G);
        assertThrows(RuntimeException.class,()->OneTimeGuestCleanup.clean(jdbc,tx,Set.of(G,G2),false));
        assertEquals(4,count("users"));assertEquals(4,count("refresh_token"));assertEquals(3,count("message"));
    }
}
